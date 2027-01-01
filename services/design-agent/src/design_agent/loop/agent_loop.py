"""Bounded Agent Loop — Model completion + RBAC tool execution + harness budget & loop-break guard.

Wraps `ModelRouterPort` and `ToolRegistryPort` inside a deterministic multi-turn loop
governed by `TaskHarnessContext` (step limits, tool-call limits, loop-break protection,
and secret-redacted OpenTelemetry-style trace spans).
"""

from __future__ import annotations

import json
from typing import Any, Iterable

from ..domain.policies import redact_secrets
from ..harness.budget_guard import compute_args_hash
from ..harness.engine import TaskHarnessContext
from ..ports.model_port import ModelRouterPort
from ..ports.tool_port import ToolRegistryPort
from .tool_call_repair import extract_json_object, normalize_tool_calls


class AgentLoop:
    """Bounded, trace-recorded ReAct-style tool loop for specialist SCADA agents."""

    def __init__(
        self,
        model_router: ModelRouterPort,
        tool_registry: ToolRegistryPort,
        harness_ctx: TaskHarnessContext,
    ) -> None:
        self.model_router = model_router
        self.tool_registry = tool_registry
        self.harness_ctx = harness_ctx

    def _build_openai_tools(self, allowed_tools: Iterable[str] | None) -> list[dict[str, Any]]:
        if hasattr(self.tool_registry, "to_openai_tools"):
            all_tools = list(self.tool_registry.to_openai_tools())
        else:
            all_tools = [
                {
                    "type": "function",
                    "function": {
                        "name": spec.name,
                        "description": spec.description,
                        "parameters": spec.input_schema or {"type": "object", "properties": {}},
                    },
                }
                for spec in self.tool_registry.list_tools()
            ]
        if allowed_tools is None:
            return all_tools
        allowed_set = {str(name).strip() for name in allowed_tools if str(name).strip()}
        if not allowed_set:
            return []
        return [t for t in all_tools if t.get("function", {}).get("name") in allowed_set]

    async def run(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        role_tier: str = "architect",
        allowed_tools: Iterable[str] | None = None,
        max_turns: int = 4,
        profile: str | None = None,
        provider_override: str | None = None,
        model_override: str | None = None,
        agent_name: str = "agent_loop",
        temperature: float = 0.2,
    ) -> dict[str, Any]:
        """Run bounded LLM <-> Tool loop with harness budget enforcement and trace spans."""
        turns_limit = max(1, int(max_turns))
        openai_tools = self._build_openai_tools(allowed_tools)
        allowed_set = (
            {str(name).strip() for name in allowed_tools if str(name).strip()}
            if allowed_tools is not None
            else None
        )

        messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]

        tool_results: list[dict[str, Any]] = []
        last_content = ""
        last_provider = "unknown"
        last_model = "unknown"
        is_mock = False
        stopped_reason = "completed"
        turns_executed = 0

        with self.harness_ctx.tracer.start_span(
            f"agent_loop.{role_tier}",
            agent=agent_name,
            metadata={"role_tier": role_tier, "max_turns": turns_limit, "tool_count": len(openai_tools)},
        ) as loop_span:
            for turn in range(1, turns_limit + 1):
                step_ok, step_reason = self.harness_ctx.record_step(
                    f"{agent_name}:turn_{turn}",
                    agent=agent_name,
                )
                if not step_ok:
                    stopped_reason = f"budget_exceeded: {step_reason}"
                    break

                turns_executed = turn
                with self.harness_ctx.tracer.start_span(
                    f"llm.complete.{role_tier}",
                    agent=agent_name,
                    metadata={"turn": turn},
                ) as llm_span:
                    resp = await self.model_router.complete(
                        role_tier=role_tier,
                        messages=messages,
                        tools=openai_tools or None,
                        profile=profile,
                        provider_override=provider_override,
                        model_override=model_override,
                        temperature=temperature,
                    )
                    last_content = str(resp.get("content") or "")
                    last_provider = str(resp.get("provider") or "unknown")
                    last_model = str(resp.get("model") or "unknown")
                    is_mock = bool(resp.get("mock", False))
                    llm_span.set_metadata("provider", last_provider)
                    llm_span.set_metadata("model", last_model)
                    llm_span.set_metadata("mock", is_mock)

                tool_calls = normalize_tool_calls(resp)
                if not tool_calls:
                    stopped_reason = "completed"
                    break

                messages.append(
                    {
                        "role": "assistant",
                        "content": last_content,
                        "tool_calls": [
                            {
                                "id": tc["id"],
                                "type": "function",
                                "function": {
                                    "name": tc["name"],
                                    "arguments": json.dumps(tc["arguments"], ensure_ascii=False),
                                },
                            }
                            for tc in tool_calls
                        ],
                    }
                )

                loop_broken = False
                for tc in tool_calls:
                    t_name = tc["name"]
                    t_args = tc["arguments"]
                    t_id = tc["id"]

                    if allowed_set is not None and t_name not in allowed_set:
                        err_payload = {
                            "ok": False,
                            "error": f"Tool '{t_name}' is not in allowed_tools for {agent_name}.",
                        }
                        tool_results.append({"tool": t_name, "args": t_args, "result": err_payload})
                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": t_id,
                                "name": t_name,
                                "content": json.dumps(err_payload, ensure_ascii=False),
                            }
                        )
                        continue

                    args_hash = compute_args_hash(t_args)
                    call_ok, call_reason = self.harness_ctx.record_tool_call(
                        t_name,
                        args_hash=args_hash,
                        agent=agent_name,
                    )
                    if not call_ok:
                        stopped_reason = f"tool_loop_or_budget_break: {call_reason}"
                        loop_broken = True
                        break

                    with self.harness_ctx.tracer.start_span(
                        f"tool.{t_name}",
                        agent=agent_name,
                        metadata={"tool": t_name, "args_hash": args_hash},
                    ) as tool_span:
                        try:
                            result = await self.tool_registry.invoke(
                                t_name,
                                t_args,
                                self.harness_ctx.actor,
                            )
                            tool_span.set_metadata("ok", bool(result.get("ok", True)))
                        except Exception as exc:  # noqa: BLE001
                            safe_err = redact_secrets(str(exc))
                            result = {"ok": False, "error": safe_err}
                            tool_span.set_metadata("ok", False)
                            tool_span.set_metadata("error", safe_err)

                    tool_results.append({"tool": t_name, "args": t_args, "result": result})
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": t_id,
                            "name": t_name,
                            "content": json.dumps(result, ensure_ascii=False),
                        }
                    )

                if loop_broken:
                    break
            else:
                stopped_reason = "max_turns_reached"

            loop_span.set_metadata("turns", turns_executed)
            loop_span.set_metadata("stopped_reason", stopped_reason)
            loop_span.set_metadata("tool_calls_executed", len(tool_results))

        return {
            "content": redact_secrets(last_content),
            "parsed": extract_json_object(last_content),
            "tool_results": tool_results,
            "turns": turns_executed,
            "provider": last_provider,
            "model": last_model,
            "mock": is_mock,
            "stopped_reason": stopped_reason,
        }
