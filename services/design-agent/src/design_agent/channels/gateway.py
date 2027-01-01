"""Omni-Channel Gateway — Central router for Web Studio, Telegram, WhatsApp, Messenger & Webhooks.

Manages registered `ChannelPort` adapters, enforces enabled/disabled fail-closed gating,
normalizes inbound payloads into `InboundEnvelope`, and routes outbound responses.
"""

from __future__ import annotations

import inspect
import threading
from typing import Any

from ..domain.contracts import ActorContext, InboundEnvelope
from ..ports.protocol_port import ChannelPort
from .social_stubs import (
    GenericWebhookChannel,
    MessengerChannel,
    TelegramChannel,
    WhatsAppChannel,
)
from .web_studio import WebStudioChannel


class ChannelNotFoundError(KeyError):
    """Raised when an operation references an unregistered channel_id."""


class ChannelDisabledError(PermissionError):
    """Raised when an inbound or outbound request targets a disabled channel."""


class ChannelGateway:
    """Thread-safe Omni-Channel Gateway managing all `ChannelPort` adapters."""

    def __init__(self, channels: list[ChannelPort] | None = None) -> None:
        self._lock = threading.RLock()
        self._channels: dict[str, ChannelPort] = {}
        for ch in channels or []:
            self.register(ch)

    @classmethod
    def create_default(cls) -> ChannelGateway:
        """Create a gateway with Web Studio enabled and social/webhook stubs ready (disabled)."""
        return cls(
            channels=[
                WebStudioChannel(enabled=True),
                TelegramChannel(enabled=False),
                WhatsAppChannel(enabled=False),
                MessengerChannel(enabled=False),
                GenericWebhookChannel(enabled=False),
            ]
        )

    def register(self, channel: ChannelPort) -> None:
        channel_id = (getattr(channel, "channel_id", "") or "").strip()
        if not channel_id:
            raise ValueError("ChannelPort.channel_id must be a non-empty string.")
        if not isinstance(channel, ChannelPort):
            raise TypeError(f"Channel '{channel_id}' does not satisfy ChannelPort protocol.")
        with self._lock:
            self._channels[channel_id] = channel

    def unregister(self, channel_id: str) -> bool:
        with self._lock:
            return self._channels.pop(channel_id, None) is not None

    def get(self, channel_id: str) -> ChannelPort | None:
        with self._lock:
            return self._channels.get(channel_id)

    def list_channels(self, *, include_disabled: bool = True) -> list[dict[str, Any]]:
        with self._lock:
            channels = [self._channels[k] for k in sorted(self._channels.keys())]
        result: list[dict[str, Any]] = []
        for ch in channels:
            if not include_disabled and not ch.enabled:
                continue
            result.append(
                {
                    "channel_id": ch.channel_id,
                    "display_name": ch.display_name,
                    "enabled": bool(ch.enabled),
                }
            )
        return result

    def _require_enabled_channel(self, channel_id: str) -> ChannelPort:
        with self._lock:
            ch = self._channels.get(channel_id)
        if ch is None:
            raise ChannelNotFoundError(f"Unknown channel '{channel_id}'.")
        if not ch.enabled:
            raise ChannelDisabledError(f"Channel '{channel_id}' is disabled.")
        return ch

    def normalize_inbound(
        self,
        channel_id: str,
        raw_payload: dict[str, Any],
        *,
        verified_actor: ActorContext | None = None,
        raw_body: bytes | str | None = None,
        signature: str | None = None,
    ) -> InboundEnvelope:
        """Normalize an inbound message from a registered, enabled channel."""
        channel = self._require_enabled_channel(channel_id)
        sig = inspect.signature(channel.normalize_inbound)
        kwargs: dict[str, Any] = {}
        if "verified_actor" in sig.parameters:
            kwargs["verified_actor"] = verified_actor
        if "raw_body" in sig.parameters and raw_body is not None:
            kwargs["raw_body"] = raw_body
        if "signature" in sig.parameters and signature is not None:
            kwargs["signature"] = signature
        return channel.normalize_inbound(raw_payload, **kwargs)

    async def send_outbound(
        self,
        channel_id: str,
        thread_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        """Route an outbound response to a registered, enabled channel."""
        channel = self._require_enabled_channel(channel_id)
        return await channel.send_outbound(thread_id, payload)
