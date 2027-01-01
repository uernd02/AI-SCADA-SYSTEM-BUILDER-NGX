"""Pure ModelRouterPort — Abstracts LiteLLM / Ollama / Gemini / OpenAI / Free APIs."""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable


@runtime_checkable
class ModelRouterPort(Protocol):
    async def complete(
        self,
        *,
        role_tier: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        response_format: dict[str, Any] | None = None,
        profile: str | None = None,
        provider_override: str | None = None,
        model_override: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
    ) -> dict[str, Any]:
        """Return normalized completion payload: {content, tool_calls, provider, model, usage}."""
        ...

    def get_public_config(self) -> dict[str, Any]:
        """Return safe non-secret model router settings & configured status flags."""
        ...

    def set_runtime_secret(self, provider_id: str, api_key: str) -> None:
        """Store API key in server RAM only (never persisted to disk)."""
        ...

    async def probe_health(self) -> dict[str, Any]:
        """Check LAN Ollama reachability and configured cloud API readiness."""
        ...
