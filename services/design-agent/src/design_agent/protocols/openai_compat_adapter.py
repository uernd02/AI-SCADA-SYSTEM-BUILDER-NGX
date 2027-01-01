"""OpenAI-Compatible Chat Completions Protocol Adapter (`/v1/chat/completions`).

Implements `InteropProtocolPort` so any OpenAI SDK, IDE, or external orchestration tool
can talk directly to Design Builder AI without custom client glue.

Security & Routing guarantees:
- Fail-closed RBAC default: defaults to `ActorContext(actor="anonymous", role="viewer", is_admin=False)`
  when no authenticated `actor` is provided by the server transport.
- Maps model suffixes (e.g., `design-builder-ai/faceplate`) to `metadata["route_override"]`
  instead of `model_profile`.
- Recursively redacts secrets from assistant content and `tool_calls`.
"""

from __future__ import annotations

import time
from typing import Any

from ..domain.contracts import ActorContext, InboundEnvelope, new_id
from ..domain.policies import redact_secrets


def _redact_recursive(value: Any) -> Any:
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [_redact_recursive(v) for v in value]
    if isinstance(value, tuple):
        return [_redact_recursive(v) for v in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k)): _redact_recursive(v) for k, v in value.items()}
    return value


def _extract_content_and_attachments(raw_content: Any) -> tuple[str, list[dict[str, Any]]]:
    if isinstance(raw_content, str):
        return raw_content.strip(), []
    if isinstance(raw_content, list):
        texts: list[str] = []
        attachments: list[dict[str, Any]] = []
        for part in raw_content:
            if isinstance(part, str):
                if part.strip():
                    texts.append(part.strip())
            elif isinstance(part, dict):
                ptype = str(part.get("type") or "").lower()
                if ptype == "text" and isinstance(part.get("text"), str):
                    if part["text"].strip():
                        texts.append(part["text"].strip())
                else:
                    attachments.append(part)
        return "\n".join(texts).strip(), attachments
    return str(raw_content or "").strip(), []


class OpenAICompatProtocolAdapter:
    """OpenAI `/v1/chat/completions` adapter implementing `InteropProtocolPort`."""

    protocol_id: str = "openai_compat"
    display_name: str = "OpenAI-Compatible Chat Completions API"
    version: str = "v1"

    def __init__(
        self,
        *,
        default_model: str = "design-builder-ai",
        available_models: list[str] | None = None,
    ) -> None:
        self.default_model = default_model
        self.available_models = list(
            available_models
            or [
                "design-builder-ai",
                "design-builder-ai/scada-layout",
                "design-builder-ai/faceplate",
                "design-builder-ai/robotics-3d",
            ]
        )

    def describe(self) -> dict[str, Any]:
        return {
            "protocol_id": self.protocol_id,
            "display_name": self.display_name,
            "version": self.version,
            "default_model": self.default_model,
            "models": list(self.available_models),
            "endpoints": {
                "models": "/v1/models",
                "chat_completions": "/v1/chat/completions",
            },
        }

    def list_models(self) -> dict[str, Any]:
        created = int(time.time())
        return {
            "object": "list",
            "data": [
                {
                    "id": model_id,
                    "object": "model",
                    "created": created,
                    "owned_by": "merge-design-builder-ai",
                }
                for model_id in self.available_models
            ],
        }

    def normalize_chat_completion_request(
        self,
        payload: dict[str, Any],
        *,
        actor: ActorContext | None = None,
    ) -> InboundEnvelope:
        """Convert an OpenAI `/v1/chat/completions` request dict into `InboundEnvelope`."""
        if not isinstance(payload, dict):
            raise ValueError("OpenAI chat completion payload must be a JSON object.")

        messages = payload.get("messages")
        if not isinstance(messages, list) or not messages:
            raise ValueError("OpenAI chat completion request requires a non-empty 'messages' list.")

        prompt = ""
        attachments: list[dict[str, Any]] = []
        for msg in reversed(messages):
            if not isinstance(msg, dict):
                continue
            if msg.get("role") == "user":
                prompt, attachments = _extract_content_and_attachments(msg.get("content"))
                if prompt:
                    break

        if not prompt:
            last = messages[-1] if isinstance(messages[-1], dict) else {}
            prompt, attachments = _extract_content_and_attachments(last.get("content"))

        if not prompt:
            raise ValueError("No non-empty user message content found in 'messages'.")

        raw_meta = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
        requested_model = str(payload.get("model") or self.default_model).strip() or self.default_model

        # Fail-closed RBAC default when no verified actor is provided by server transport
        base_actor = actor or ActorContext(actor="anonymous", role="viewer", is_admin=False)
        effective_actor = base_actor.model_copy(
            update={
                "channel": "openai_compat",
                "project_id": base_actor.project_id or raw_meta.get("project_id") or payload.get("project_id"),
                "scene_id": base_actor.scene_id or raw_meta.get("scene_id") or payload.get("scene_id"),
                "zone_id": base_actor.zone_id or raw_meta.get("zone_id"),
            }
        )

        thread_id = str(
            payload.get("thread_id")
            or raw_meta.get("thread_id")
            or new_id("thr")
        )

        model_override = None if requested_model in self.available_models else requested_model
        route_override = raw_meta.get("route_override")
        if not route_override and "/" in requested_model and requested_model.startswith("design-builder-ai/"):
            route_override = requested_model.split("/", 1)[1]

        envelope_meta: dict[str, Any] = {
            **raw_meta,
            "source_protocol": "openai_compat",
            "requested_model": requested_model,
            "stream": bool(payload.get("stream", False)),
            "messages": messages,
        }
        if route_override:
            envelope_meta["route_override"] = route_override
        if payload.get("user"):
            envelope_meta["openai_user"] = str(payload["user"])

        return InboundEnvelope(
            thread_id=thread_id,
            prompt=prompt,
            actor=effective_actor,
            attachments=attachments,
            model_profile=raw_meta.get("model_profile"),
            provider_override=raw_meta.get("provider_override"),
            model_override=model_override,
            metadata=envelope_meta,
        )

    def format_chat_completion_response(
        self,
        envelope: InboundEnvelope,
        content: str,
        *,
        model: str | None = None,
        finish_reason: str = "stop",
        usage: dict[str, int] | None = None,
        tool_calls: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Format a response in standard OpenAI `chat.completion` JSON format with secret redaction."""
        safe_content = redact_secrets(content)
        resolved_model = model or str(envelope.metadata.get("requested_model") or self.default_model)
        message_obj: dict[str, Any] = {
            "role": "assistant",
            "content": safe_content,
        }
        if tool_calls:
            message_obj["tool_calls"] = _redact_recursive(tool_calls)

        prompt_tokens = int((usage or {}).get("prompt_tokens", max(1, len(envelope.prompt.split()))))
        completion_tokens = int((usage or {}).get("completion_tokens", max(1, len(safe_content.split()))))
        total_tokens = int((usage or {}).get("total_tokens", prompt_tokens + completion_tokens))

        return {
            "id": f"chatcmpl-{envelope.task_id}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": resolved_model,
            "choices": [
                {
                    "index": 0,
                    "message": message_obj,
                    "finish_reason": finish_reason,
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": total_tokens,
            },
            "x_design_agent": {
                "thread_id": envelope.thread_id,
                "task_id": envelope.task_id,
            },
        }

    def format_stream_chunk(
        self,
        completion_id: str,
        model: str,
        *,
        delta_content: str | None = None,
        finish_reason: str | None = None,
    ) -> dict[str, Any]:
        """Format an OpenAI SSE `chat.completion.chunk` event payload."""
        delta: dict[str, Any] = {}
        if delta_content is not None:
            delta["content"] = redact_secrets(delta_content)
        return {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": int(time.time()),
            "model": model,
            "choices": [
                {
                    "index": 0,
                    "delta": delta,
                    "finish_reason": finish_reason,
                }
            ],
        }
