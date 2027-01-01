"""MCP Protocol Adapter — Bi-directional Model Context Protocol (JSON-RPC 2.0) interop.

Implements `InteropProtocolPort` with:
1. Outbound MCP HTTP client (`discover_remote_tools`, `call_remote_tool`,
   `register_remote_mcp_tools`) compatible with MERGE SCADA's `/api/mcp/rpc` endpoint,
   forwarding `x-user-role`, `x-user-actor`, and `x-user-is-admin`.
2. Inbound MCP JSON-RPC 2.0 dispatcher (`handle_jsonrpc`) exposing Design Builder AI's
   `ToolRegistryPort` tools and optional agentic task runner to external MCP clients,
   with fail-closed RBAC defaults and recursive secret redaction.
"""

from __future__ import annotations

import itertools
import json
from typing import Any, Awaitable, Callable

import httpx

from ..domain.contracts import ActorContext, InboundEnvelope, RiskLevel
from ..domain.policies import is_role_authorized, redact_secrets
from ..ports.tool_port import ToolRegistryPort, ToolSpec
from ..tools.registry import ToolAuthorizationError, ToolExecutionError, ToolNotFoundError

AgentTaskHandler = Callable[[InboundEnvelope], Awaitable[dict[str, Any]]]

AGENT_TASK_TOOL_NAME = "design_agent_run_task"


def _redact_recursive(value: Any) -> Any:
    """Recursively redact secrets from nested keys and values."""
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [_redact_recursive(v) for v in value]
    if isinstance(value, tuple):
        return [_redact_recursive(v) for v in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k)): _redact_recursive(v) for k, v in value.items()}
    return value


def _jsonrpc_result(rpc_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "result": _redact_recursive(result)}


def _jsonrpc_error(
    rpc_id: Any,
    code: int,
    message: str,
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    err: dict[str, Any] = {"code": code, "message": redact_secrets(message)}
    if data is not None:
        err["data"] = _redact_recursive(data)
    return {"jsonrpc": "2.0", "id": rpc_id, "error": err}


def _infer_remote_risk_level(tool_descriptor: dict[str, Any]) -> RiskLevel:
    annotations = tool_descriptor.get("annotations")
    if isinstance(annotations, dict):
        if annotations.get("destructiveHint") is True:
            return RiskLevel.DESTRUCTIVE
        if annotations.get("readOnlyHint") is True:
            return RiskLevel.READ
    if tool_descriptor.get("readOnly") is True:
        return RiskLevel.READ
    return RiskLevel.MUTATE


class McpProtocolAdapter:
    """Bi-directional MCP (2024-11-05) adapter implementing `InteropProtocolPort`."""

    protocol_id: str = "mcp"
    display_name: str = "Model Context Protocol (MCP)"
    version: str = "2024-11-05"

    def __init__(
        self,
        tool_registry: ToolRegistryPort,
        *,
        server_name: str = "merge-design-builder-ai",
        server_version: str = "1.0.0",
        task_handler: AgentTaskHandler | None = None,
        http_client: httpx.AsyncClient | None = None,
        default_headers: dict[str, str] | None = None,
    ) -> None:
        self.tool_registry = tool_registry
        self.server_name = server_name
        self.server_version = server_version
        self.task_handler = task_handler
        self._http_client = http_client
        self._default_headers = dict(default_headers or {})
        self._rpc_id_counter = itertools.count(1)

    def describe(self) -> dict[str, Any]:
        return {
            "protocol_id": self.protocol_id,
            "display_name": self.display_name,
            "version": self.version,
            "server_info": {
                "name": self.server_name,
                "version": self.server_version,
            },
            "capabilities": {
                "outbound_mcp_http_client": True,
                "inbound_mcp_jsonrpc_server": True,
                "agent_task_tool": self.task_handler is not None,
            },
            "endpoints": {
                "rpc": "/api/design-agent/mcp/rpc",
            },
        }

    # ------------------------------------------------------------------
    # Outbound MCP HTTP Client (e.g., MERGE SCADA `/api/mcp/rpc`)
    # ------------------------------------------------------------------

    async def rpc_call(
        self,
        mcp_http_url: str,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        headers: dict[str, str] | None = None,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        """Send a JSON-RPC 2.0 POST request to a remote MCP HTTP endpoint."""
        rpc_id = next(self._rpc_id_counter)
        body = {
            "jsonrpc": "2.0",
            "id": rpc_id,
            "method": method,
            "params": params or {},
        }
        merged_headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            **self._default_headers,
            **(headers or {}),
        }

        try:
            if self._http_client is not None:
                resp = await self._http_client.post(
                    mcp_http_url,
                    json=body,
                    headers=merged_headers,
                    timeout=timeout,
                )
            else:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    resp = await client.post(
                        mcp_http_url,
                        json=body,
                        headers=merged_headers,
                    )
            resp.raise_for_status()
            payload = resp.json()
        except Exception as exc:
            raise RuntimeError(
                f"Remote MCP RPC '{method}' failed: {redact_secrets(str(exc))}"
            ) from None

        if not isinstance(payload, dict):
            raise RuntimeError("Remote MCP RPC returned a non-object JSON payload.")

        if "error" in payload and payload["error"] is not None:
            err = payload["error"]
            msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
            code = err.get("code", -32603) if isinstance(err, dict) else -32603
            raise RuntimeError(f"Remote MCP error ({code}): {redact_secrets(msg)}")

        result = payload.get("result")
        return result if isinstance(result, dict) else {"result": result}

    async def discover_remote_tools(
        self,
        mcp_http_url: str,
        *,
        headers: dict[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        """Discover remote MCP tool descriptors via `tools/list`."""
        result = await self.rpc_call(
            mcp_http_url,
            "tools/list",
            {},
            headers=headers,
        )
        tools = result.get("tools", [])
        if not isinstance(tools, list):
            return []
        return [t for t in tools if isinstance(t, dict) and t.get("name")]

    async def call_remote_tool(
        self,
        mcp_http_url: str,
        tool_name: str,
        arguments: dict[str, Any] | None = None,
        *,
        actor: ActorContext | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Invoke a remote MCP tool via `tools/call` and normalize its result."""
        req_headers = dict(headers or {})
        if actor is not None:
            req_headers.setdefault("x-user-role", actor.role)
            req_headers.setdefault("x-user-actor", actor.actor)
            req_headers.setdefault("x-user-is-admin", "true" if actor.is_admin else "false")

        result = await self.rpc_call(
            mcp_http_url,
            "tools/call",
            {"name": tool_name, "arguments": arguments or {}},
            headers=req_headers,
        )
        if result.get("isError"):
            content = result.get("structuredContent") or result.get("content")
            raise RuntimeError(f"Remote MCP tool '{tool_name}' error: {redact_secrets(str(content))}")

        if isinstance(result.get("structuredContent"), dict):
            return _redact_recursive(result["structuredContent"])

        content_blocks = result.get("content")
        if isinstance(content_blocks, list) and content_blocks:
            first = content_blocks[0]
            if isinstance(first, dict) and isinstance(first.get("text"), str):
                text = first["text"]
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, dict):
                        return _redact_recursive(parsed)
                    return {"ok": True, "result": _redact_recursive(parsed)}
                except json.JSONDecodeError:
                    return {"ok": True, "text": redact_secrets(text)}
        return _redact_recursive(result)

    async def register_remote_mcp_tools(
        self,
        tool_registry: ToolRegistryPort,
        mcp_http_url: str,
        prefix: str = "scada_",
        *,
        headers: dict[str, str] | None = None,
        tags: list[str] | None = None,
    ) -> list[ToolSpec]:
        """Discover remote MCP tools and register proxy handlers into `tool_registry`."""
        remote_tools = await self.discover_remote_tools(mcp_http_url, headers=headers)
        registered: list[ToolSpec] = []
        base_tags = list(tags or ["mcp", "remote"])

        for tool_desc in remote_tools:
            remote_name = str(tool_desc["name"]).strip()
            local_name = (
                remote_name
                if (not prefix or remote_name.startswith(prefix))
                else f"{prefix}{remote_name}"
            )
            input_schema = tool_desc.get("inputSchema")
            if not isinstance(input_schema, dict):
                input_schema = {"type": "object", "properties": {}}
            spec = ToolSpec(
                name=local_name,
                description=str(tool_desc.get("description") or f"Remote MCP tool '{remote_name}'"),
                input_schema=input_schema,
                risk_level=_infer_remote_risk_level(tool_desc),
                source="mcp",
                tags=sorted(set(base_tags)),
            )

            def _make_handler(target_tool: str) -> Callable[[dict[str, Any], ActorContext], Awaitable[dict[str, Any]]]:
                async def _proxy(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
                    return await self.call_remote_tool(
                        mcp_http_url,
                        target_tool,
                        args,
                        actor=actor,
                        headers=headers,
                    )

                return _proxy

            tool_registry.register(spec, _make_handler(remote_name))
            registered.append(spec)
        return registered

    # ------------------------------------------------------------------
    # Inbound MCP JSON-RPC 2.0 Server Dispatcher
    # ------------------------------------------------------------------

    def _list_exposed_mcp_tools(self) -> list[dict[str, Any]]:
        if hasattr(self.tool_registry, "to_mcp_tools"):
            tools = list(self.tool_registry.to_mcp_tools())
        else:
            tools = [
                {
                    "name": spec.name,
                    "description": spec.description,
                    "inputSchema": spec.input_schema,
                    "annotations": {
                        "readOnlyHint": spec.risk_level == RiskLevel.READ,
                        "destructiveHint": spec.risk_level == RiskLevel.DESTRUCTIVE,
                    },
                }
                for spec in self.tool_registry.list_tools()
            ]

        if self.task_handler is not None and not any(t["name"] == AGENT_TASK_TOOL_NAME for t in tools):
            tools.append(
                {
                    "name": AGENT_TASK_TOOL_NAME,
                    "description": (
                        "Run a non-destructive Design Builder AI multi-agent SCADA design task "
                        "and return a staged PreviewBundle or analysis."
                    ),
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "prompt": {"type": "string", "description": "Engineering design prompt."},
                            "thread_id": {"type": "string", "description": "Optional conversation thread ID."},
                            "project_id": {"type": "string", "description": "Optional target SCADA project ID."},
                            "scene_id": {"type": "string", "description": "Optional target scene ID."},
                            "model_profile": {"type": "string", "description": "Optional routing profile."},
                        },
                        "required": ["prompt"],
                    },
                    "annotations": {
                        "readOnlyHint": False,
                        "destructiveHint": False,
                    },
                }
            )
        return tools

    async def handle_jsonrpc(
        self,
        payload: dict[str, Any],
        actor: ActorContext | None = None,
    ) -> dict[str, Any] | None:
        """Dispatch an inbound MCP JSON-RPC 2.0 request or notification."""
        if not isinstance(payload, dict):
            return _jsonrpc_error(None, -32600, "Invalid Request: expected a JSON-RPC 2.0 object.")

        has_id = "id" in payload and payload["id"] is not None
        rpc_id = payload.get("id") if has_id else None

        if payload.get("jsonrpc") != "2.0" or not isinstance(payload.get("method"), str) or not payload["method"].strip():
            return _jsonrpc_error(
                rpc_id,
                -32600,
                'Invalid Request: jsonrpc must be "2.0" and method must be a non-empty string.',
            )

        method = payload["method"].strip()
        params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

        if not has_id and method.startswith("notifications/"):
            return None

        if method == "initialize":
            return _jsonrpc_result(
                rpc_id,
                {
                    "protocolVersion": self.version,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {
                        "name": self.server_name,
                        "version": self.server_version,
                    },
                },
            )

        if method == "notifications/initialized":
            return _jsonrpc_result(rpc_id, {}) if has_id else None

        if method == "ping":
            return _jsonrpc_result(rpc_id, {})

        if method == "tools/list":
            return _jsonrpc_result(rpc_id, {"tools": self._list_exposed_mcp_tools()})

        if method == "tools/call":
            tool_name = str(params.get("name") or "").strip()
            if not tool_name:
                return _jsonrpc_error(
                    rpc_id,
                    -32602,
                    'Invalid params: tools/call requires a non-empty string "name".',
                )
            tool_args = params.get("arguments", params.get("args", {}))
            if tool_args is None:
                tool_args = {}
            if not isinstance(tool_args, dict):
                return _jsonrpc_error(
                    rpc_id,
                    -32602,
                    'Invalid params: "arguments" must be a JSON object.',
                )

            effective_actor = (
                actor or ActorContext(actor="anonymous", role="viewer", is_admin=False)
            ).model_copy(update={"channel": "mcp"})

            try:
                if tool_name == AGENT_TASK_TOOL_NAME and self.task_handler is not None:
                    allowed, reason = is_role_authorized(effective_actor, RiskLevel.DRAFT)
                    if not allowed:
                        raise ToolAuthorizationError(reason)
                    prompt = str(tool_args.get("prompt") or "").strip()
                    if not prompt:
                        return _jsonrpc_error(
                            rpc_id,
                            -32602,
                            'Invalid params: "prompt" is required for design_agent_run_task.',
                        )
                    envelope_kwargs: dict[str, Any] = {
                        "prompt": prompt,
                        "actor": effective_actor.model_copy(
                            update={
                                "project_id": effective_actor.project_id or tool_args.get("project_id"),
                                "scene_id": effective_actor.scene_id or tool_args.get("scene_id"),
                            }
                        ),
                        "model_profile": tool_args.get("model_profile"),
                        "metadata": {"source_protocol": "mcp"},
                    }
                    if tool_args.get("thread_id"):
                        envelope_kwargs["thread_id"] = str(tool_args["thread_id"])
                    envelope = InboundEnvelope(**envelope_kwargs)
                    raw_result = await self.task_handler(envelope)
                    result = _redact_recursive(raw_result)
                else:
                    result = _redact_recursive(
                        await self.tool_registry.invoke(tool_name, tool_args, effective_actor)
                    )

                text = json.dumps(result, ensure_ascii=False, indent=2)
                return _jsonrpc_result(
                    rpc_id,
                    {
                        "content": [{"type": "text", "text": text}],
                        "structuredContent": result,
                        "isError": False,
                    },
                )
            except ToolAuthorizationError as exc:
                return _jsonrpc_error(
                    rpc_id,
                    -32003,
                    str(exc),
                    {"code": "FORBIDDEN", "tool": tool_name},
                )
            except ToolNotFoundError as exc:
                return _jsonrpc_error(
                    rpc_id,
                    -32602,
                    str(exc),
                    {"code": "UNKNOWN_MCP_TOOL", "tool": tool_name},
                )
            except (ToolExecutionError, Exception) as exc:
                err_payload = _redact_recursive(
                    {"ok": False, "error": redact_secrets(str(exc)), "tool": tool_name}
                )
                return _jsonrpc_result(
                    rpc_id,
                    {
                        "content": [{"type": "text", "text": json.dumps(err_payload, ensure_ascii=False)}],
                        "structuredContent": err_payload,
                        "isError": True,
                    },
                )

        if not has_id:
            return None

        return _jsonrpc_error(rpc_id, -32601, f"Method not found: {method}")
