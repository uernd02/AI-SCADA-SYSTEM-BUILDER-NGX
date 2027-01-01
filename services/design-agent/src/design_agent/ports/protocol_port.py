"""Pure ProtocolPort & ChannelPort — Protocol-agnostic Interop (MCP/A2A/OpenAI/Future) & Omni-Channel."""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from ..domain.contracts import InboundEnvelope


@runtime_checkable
class InteropProtocolPort(Protocol):
    protocol_id: str  # e.g. "mcp", "a2a", "openai_compat", "future_rpc"
    display_name: str
    version: str

    def describe(self) -> dict[str, Any]: ...


@runtime_checkable
class ChannelPort(Protocol):
    channel_id: str  # e.g. "web_studio", "telegram", "whatsapp", "messenger", "webhook"
    display_name: str
    enabled: bool

    def normalize_inbound(self, raw_payload: dict[str, Any]) -> InboundEnvelope: ...
    async def send_outbound(self, thread_id: str, payload: dict[str, Any]) -> dict[str, Any]: ...
