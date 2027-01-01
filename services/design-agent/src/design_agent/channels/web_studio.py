"""Web Studio Channel — Primary enabled channel for the MERGE Design Studio Web UI.

Implements `ChannelPort` (`enabled = True`), normalizing Web Studio chat / preview
requests into `InboundEnvelope` and routing outbound events/responses with:
- Fail-closed RBAC: NEVER trusts `role`, `is_admin`, or privilege fields from untrusted
  `raw_payload` JSON; uses `verified_actor` provided by authenticated server transport,
  or defaults strictly to `ActorContext(actor="anonymous", role="viewer", is_admin=False)`.
- Bounded LRU in-memory outbound history (`max_entries_per_thread`, `max_threads`).
- Recursive secret redaction across keys and values.
"""

from __future__ import annotations

from collections import OrderedDict, deque
import threading
from typing import Any, Awaitable, Callable

from ..domain.contracts import ActorContext, InboundEnvelope, new_id, utc_now_iso
from ..domain.policies import redact_secrets

OutboundHandler = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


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


class WebStudioChannel:
    """Primary Web UI channel implementing `ChannelPort`."""

    channel_id: str = "web_studio"
    display_name: str = "MERGE Design Studio Web UI"
    enabled: bool = True

    def __init__(
        self,
        *,
        enabled: bool = True,
        outbound_handler: OutboundHandler | None = None,
        max_entries_per_thread: int = 100,
        max_threads: int = 200,
    ) -> None:
        self.enabled = bool(enabled)
        self._outbound_handler = outbound_handler
        self._max_entries_per_thread = max(1, int(max_entries_per_thread))
        self._max_threads = max(1, int(max_threads))
        self._lock = threading.RLock()
        self._outbound_log: OrderedDict[str, deque[dict[str, Any]]] = OrderedDict()

    def normalize_inbound(
        self,
        raw_payload: dict[str, Any],
        *,
        verified_actor: ActorContext | None = None,
    ) -> InboundEnvelope:
        """Normalize a Web Studio request payload into a typed `InboundEnvelope`.

        Security: `role`, `is_admin`, and actor privileges inside `raw_payload` are
        ALWAYS ignored. Caller identity & RBAC role MUST come from `verified_actor`
        resolved by the authenticated server transport, else fail closed to `viewer`.
        """
        if not isinstance(raw_payload, dict):
            raise ValueError("Web Studio payload must be a JSON object.")

        prompt = str(
            raw_payload.get("prompt")
            or raw_payload.get("message")
            or raw_payload.get("text")
            or ""
        ).strip()
        if not prompt:
            raise ValueError("Web Studio payload requires a non-empty 'prompt'.")

        if verified_actor is not None:
            actor = verified_actor.model_copy(
                update={
                    "channel": self.channel_id,
                    "project_id": verified_actor.project_id or raw_payload.get("project_id"),
                    "scene_id": verified_actor.scene_id or raw_payload.get("scene_id"),
                    "zone_id": verified_actor.zone_id or raw_payload.get("zone_id"),
                }
            )
        else:
            # Fail-closed: NEVER trust role / is_admin / privilege fields from untrusted raw_payload
            actor = ActorContext(
                actor="anonymous",
                role="viewer",
                is_admin=False,
                channel=self.channel_id,
                project_id=raw_payload.get("project_id"),
                scene_id=raw_payload.get("scene_id"),
                zone_id=raw_payload.get("zone_id"),
            )

        attachments = raw_payload.get("attachments")
        if not isinstance(attachments, list):
            attachments = []

        metadata = raw_payload.get("metadata")
        meta_dict = dict(metadata) if isinstance(metadata, dict) else {}
        meta_dict.setdefault("channel", self.channel_id)

        envelope_kwargs: dict[str, Any] = {
            "prompt": prompt,
            "actor": actor,
            "attachments": [a for a in attachments if isinstance(a, dict)],
            "model_profile": raw_payload.get("model_profile"),
            "provider_override": raw_payload.get("provider_override"),
            "model_override": raw_payload.get("model_override"),
            "metadata": meta_dict,
        }
        if raw_payload.get("thread_id"):
            envelope_kwargs["thread_id"] = str(raw_payload["thread_id"])
        else:
            envelope_kwargs["thread_id"] = new_id("thr")
        if raw_payload.get("task_id"):
            envelope_kwargs["task_id"] = str(raw_payload["task_id"])

        return InboundEnvelope(**envelope_kwargs)

    async def send_outbound(self, thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Deliver an outbound response/event to the Web Studio UI (or bounded LRU buffer)."""
        safe_payload = _redact_recursive(payload if isinstance(payload, dict) else {"message": str(payload)})
        record = {
            "thread_id": thread_id,
            "channel": self.channel_id,
            "payload": safe_payload,
            "sent_at": utc_now_iso(),
        }
        with self._lock:
            buf = self._outbound_log.get(thread_id)
            if buf is None:
                buf = deque(maxlen=self._max_entries_per_thread)
                self._outbound_log[thread_id] = buf
            else:
                self._outbound_log.move_to_end(thread_id)
            buf.append(record)
            while len(self._outbound_log) > self._max_threads:
                self._outbound_log.popitem(last=False)

        if self._outbound_handler is not None:
            delivery = await self._outbound_handler(thread_id, safe_payload)
            return {
                "ok": True,
                "channel": self.channel_id,
                "thread_id": thread_id,
                "delivered": True,
                "delivery": _redact_recursive(delivery),
            }

        return {
            "ok": True,
            "channel": self.channel_id,
            "thread_id": thread_id,
            "delivered": True,
            "queued": True,
        }

    def get_outbound_history(self, thread_id: str) -> list[dict[str, Any]]:
        """Inspect outbound messages buffered for a thread (useful for SSE replay & tests)."""
        with self._lock:
            buf = self._outbound_log.get(thread_id)
            return list(buf) if buf is not None else []
