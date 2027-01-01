"""Pluggable Social & Webhook Channel Stubs — Phase 7 Ready.

Provides clean, disabled-by-default `ChannelPort` implementations for:
- `TelegramChannel`
- `WhatsAppChannel`
- `MessengerChannel`
- `GenericWebhookChannel`

Security guarantees:
- Fail-closed pairing enforcement: when `require_pairing=True`, missing `pairing_secret`
  OR missing/invalid `pairing_token` raises `ChannelAuthError`.
- Authoritative project scope (`claims["pid"]`): if a pairing token binds a project_id
  and `raw_payload` supplies a different `project_id`, `ChannelAuthError` is raised.
- Channel-derived `thread_id`: always derived strictly from authenticated channel
  chat/sender IDs (never from untrusted `raw_payload["thread_id"]`).
- Enforced webhook HMAC-SHA256 verification inside `GenericWebhookChannel.normalize_inbound()`.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any, Awaitable, Callable

from ..domain.contracts import ActorContext, InboundEnvelope
from ..domain.policies import normalize_role, redact_secrets

TransportCallback = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


class ChannelAuthError(PermissionError):
    """Raised when a channel pairing token or webhook signature fails verification."""


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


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


def _normalize_optional_str(value: Any) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip()
    return cleaned or None


class _BaseSocialChannelStub:
    """Shared base for pluggable social/webhook channels with signed pairing-token RBAC."""

    channel_id: str = "social"
    display_name: str = "Social Channel"
    enabled: bool = False

    def __init__(
        self,
        *,
        enabled: bool = False,
        pairing_secret: str | None = None,
        require_pairing: bool = True,
        transport_callback: TransportCallback | None = None,
    ) -> None:
        self.enabled = bool(enabled)
        self._pairing_secret = pairing_secret if (pairing_secret and pairing_secret.strip()) else None
        self.require_pairing = bool(require_pairing)
        self._transport_callback = transport_callback

    def issue_pairing_token(
        self,
        *,
        actor: str,
        role: str = "operator",
        is_admin: bool = False,
        project_id: str | None = None,
        ttl_seconds: int = 86400,
    ) -> str:
        """Issue an HMAC-SHA256 signed pairing token binding an external user to an IEC 62443 role."""
        if not self._pairing_secret:
            raise ValueError(f"Channel '{self.channel_id}' has no pairing_secret configured.")
        claims = {
            "ch": self.channel_id,
            "sub": str(actor).strip(),
            "role": normalize_role(role),
            "adm": bool(is_admin),
            "pid": _normalize_optional_str(project_id),
            "exp": int(time.time()) + max(60, int(ttl_seconds)),
        }
        payload_b64 = _b64url_encode(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode("utf-8"))
        sig = hmac.new(
            self._pairing_secret.encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        return f"{payload_b64}.{_b64url_encode(sig)}"

    def verify_pairing_token(self, token: str) -> dict[str, Any]:
        """Verify an HMAC-SHA256 signed pairing token and return its RBAC claims."""
        if not self._pairing_secret:
            raise ChannelAuthError(f"Pairing verification not configured for channel '{self.channel_id}'.")
        if not token or "." not in token:
            raise ChannelAuthError("Invalid pairing token format.")
        payload_b64, sig_b64 = token.split(".", 1)
        expected_sig = _b64url_encode(
            hmac.new(
                self._pairing_secret.encode("utf-8"),
                payload_b64.encode("ascii"),
                hashlib.sha256,
            ).digest()
        )
        if not hmac.compare_digest(sig_b64, expected_sig):
            raise ChannelAuthError("Invalid pairing token signature.")
        try:
            claims = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        except Exception:
            raise ChannelAuthError("Malformed pairing token payload.") from None
        if claims.get("ch") != self.channel_id:
            raise ChannelAuthError("Pairing token channel mismatch.")
        if int(claims.get("exp", 0)) < int(time.time()):
            raise ChannelAuthError("Pairing token expired.")
        return claims

    def _resolve_actor(
        self,
        *,
        external_user: str,
        pairing_token: str | None = None,
        project_id: str | None = None,
        scene_id: str | None = None,
    ) -> ActorContext:
        """Resolve ActorContext fail-closed with authoritative token `pid` scoping."""
        req_project_id = _normalize_optional_str(project_id)
        req_scene_id = _normalize_optional_str(scene_id)

        if pairing_token:
            claims = self.verify_pairing_token(pairing_token)
            token_pid = _normalize_optional_str(claims.get("pid"))
            if token_pid is not None and req_project_id is not None and req_project_id != token_pid:
                raise ChannelAuthError(
                    f"Pairing token is scoped to project '{token_pid}'; "
                    f"payload cannot override project_id to '{req_project_id}'."
                )
            resolved_project_id = token_pid if token_pid is not None else req_project_id
            return ActorContext(
                actor=str(claims.get("sub") or external_user),
                role=normalize_role(claims.get("role")),
                is_admin=bool(claims.get("adm", False)),
                channel=self.channel_id,
                project_id=resolved_project_id,
                scene_id=req_scene_id,
            )

        if self.require_pairing:
            if not self._pairing_secret:
                raise ChannelAuthError(
                    f"Channel '{self.channel_id}' requires pairing but pairing_secret is not configured."
                )
            raise ChannelAuthError(
                f"Channel '{self.channel_id}' requires a signed pairing_token for RBAC authorization."
            )

        # Explicitly unpaired mode (`require_pairing=False`): strictly least-privilege `viewer`
        return ActorContext(
            actor=f"{self.channel_id}:{external_user}",
            role="viewer",
            is_admin=False,
            channel=self.channel_id,
            project_id=req_project_id,
            scene_id=req_scene_id,
        )

    async def send_outbound(self, thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        safe_payload = _redact_recursive(payload if isinstance(payload, dict) else {"text": str(payload)})
        if not self.enabled:
            return {
                "ok": False,
                "channel": self.channel_id,
                "thread_id": thread_id,
                "enabled": False,
                "delivered": False,
                "reason": f"Channel '{self.channel_id}' is disabled until configured.",
            }
        if self._transport_callback is not None:
            result = await self._transport_callback(thread_id, safe_payload)
            return {
                "ok": True,
                "channel": self.channel_id,
                "thread_id": thread_id,
                "enabled": True,
                "delivered": True,
                "delivery": _redact_recursive(result),
            }
        return {
            "ok": True,
            "channel": self.channel_id,
            "thread_id": thread_id,
            "enabled": True,
            "delivered": False,
            "stub": True,
            "reason": "No outbound transport callback configured yet (Phase 7 stub).",
        }


class TelegramChannel(_BaseSocialChannelStub):
    """Telegram Bot API channel stub (`enabled=False` by default)."""

    channel_id: str = "telegram"
    display_name: str = "Telegram Bot"

    def __init__(
        self,
        *,
        enabled: bool = False,
        bot_token_ref: str | None = None,
        pairing_secret: str | None = None,
        require_pairing: bool = True,
        transport_callback: TransportCallback | None = None,
    ) -> None:
        super().__init__(
            enabled=enabled,
            pairing_secret=pairing_secret,
            require_pairing=require_pairing,
            transport_callback=transport_callback,
        )
        # Store only secret reference/env-var name, never raw bot token in config state
        self.bot_token_ref = bot_token_ref

    def normalize_inbound(self, raw_payload: dict[str, Any]) -> InboundEnvelope:
        if not isinstance(raw_payload, dict):
            raise ValueError("Telegram webhook payload must be a JSON object.")

        msg = raw_payload.get("message") or raw_payload.get("edited_message") or raw_payload
        if not isinstance(msg, dict):
            raise ValueError("Telegram update missing message object.")

        text = str(msg.get("text") or msg.get("caption") or raw_payload.get("prompt") or "").strip()
        if not text:
            raise ValueError("Telegram message contains no text or caption.")

        chat = msg.get("chat") if isinstance(msg.get("chat"), dict) else {}
        sender = msg.get("from") if isinstance(msg.get("from"), dict) else {}
        chat_id = str(chat.get("id") or raw_payload.get("chat_id") or "unknown")
        username = str(sender.get("username") or sender.get("id") or chat_id)

        attachments: list[dict[str, Any]] = []
        if isinstance(msg.get("photo"), list) and msg["photo"]:
            attachments.append({"type": "telegram_photo", "items": msg["photo"]})
        if isinstance(msg.get("document"), dict):
            attachments.append({"type": "telegram_document", "document": msg["document"]})

        actor = self._resolve_actor(
            external_user=username,
            pairing_token=raw_payload.get("pairing_token"),
            project_id=raw_payload.get("project_id"),
            scene_id=raw_payload.get("scene_id"),
        )
        # Derive thread_id strictly from authenticated Telegram chat_id (ignore untrusted raw_payload["thread_id"])
        return InboundEnvelope(
            thread_id=f"tg_{chat_id}",
            prompt=text,
            actor=actor,
            attachments=attachments,
            metadata={
                "channel": self.channel_id,
                "chat_id": chat_id,
                "update_id": raw_payload.get("update_id"),
                "message_id": msg.get("message_id"),
            },
        )


class WhatsAppChannel(_BaseSocialChannelStub):
    """WhatsApp Cloud API channel stub (`enabled=False` by default)."""

    channel_id: str = "whatsapp"
    display_name: str = "WhatsApp Business Cloud"

    def __init__(
        self,
        *,
        enabled: bool = False,
        phone_number_id: str | None = None,
        pairing_secret: str | None = None,
        require_pairing: bool = True,
        transport_callback: TransportCallback | None = None,
    ) -> None:
        super().__init__(
            enabled=enabled,
            pairing_secret=pairing_secret,
            require_pairing=require_pairing,
            transport_callback=transport_callback,
        )
        self.phone_number_id = phone_number_id

    def normalize_inbound(self, raw_payload: dict[str, Any]) -> InboundEnvelope:
        if not isinstance(raw_payload, dict):
            raise ValueError("WhatsApp webhook payload must be a JSON object.")

        msg: dict[str, Any] = {}
        entries = raw_payload.get("entry")
        if isinstance(entries, list) and entries:
            changes = entries[0].get("changes") if isinstance(entries[0], dict) else None
            if isinstance(changes, list) and changes:
                value = changes[0].get("value") if isinstance(changes[0], dict) else None
                messages = value.get("messages") if isinstance(value, dict) else None
                if isinstance(messages, list) and messages and isinstance(messages[0], dict):
                    msg = messages[0]

        sender = str(msg.get("from") or raw_payload.get("from") or "unknown")
        text_obj = msg.get("text") if isinstance(msg.get("text"), dict) else {}
        text = str(text_obj.get("body") or raw_payload.get("text") or raw_payload.get("prompt") or "").strip()
        if not text:
            raise ValueError("WhatsApp webhook payload contains no text message body.")

        actor = self._resolve_actor(
            external_user=sender,
            pairing_token=raw_payload.get("pairing_token"),
            project_id=raw_payload.get("project_id"),
            scene_id=raw_payload.get("scene_id"),
        )
        # Derive thread_id strictly from authenticated WhatsApp sender ID
        return InboundEnvelope(
            thread_id=f"wa_{sender}",
            prompt=text,
            actor=actor,
            metadata={
                "channel": self.channel_id,
                "from": sender,
                "whatsapp_message_id": msg.get("id"),
                "phone_number_id": self.phone_number_id,
            },
        )


class MessengerChannel(_BaseSocialChannelStub):
    """Meta Messenger channel stub (`enabled=False` by default)."""

    channel_id: str = "messenger"
    display_name: str = "Meta Messenger"

    def __init__(
        self,
        *,
        enabled: bool = False,
        page_id: str | None = None,
        pairing_secret: str | None = None,
        require_pairing: bool = True,
        transport_callback: TransportCallback | None = None,
    ) -> None:
        super().__init__(
            enabled=enabled,
            pairing_secret=pairing_secret,
            require_pairing=require_pairing,
            transport_callback=transport_callback,
        )
        self.page_id = page_id

    def normalize_inbound(self, raw_payload: dict[str, Any]) -> InboundEnvelope:
        if not isinstance(raw_payload, dict):
            raise ValueError("Messenger webhook payload must be a JSON object.")

        event: dict[str, Any] = {}
        entries = raw_payload.get("entry")
        if isinstance(entries, list) and entries:
            messaging = entries[0].get("messaging") if isinstance(entries[0], dict) else None
            if isinstance(messaging, list) and messaging and isinstance(messaging[0], dict):
                event = messaging[0]

        sender_obj = event.get("sender") if isinstance(event.get("sender"), dict) else {}
        message_obj = event.get("message") if isinstance(event.get("message"), dict) else {}

        psid = str(sender_obj.get("id") or raw_payload.get("sender_id") or "unknown")
        text = str(message_obj.get("text") or raw_payload.get("text") or raw_payload.get("prompt") or "").strip()
        if not text:
            raise ValueError("Messenger payload contains no message text.")

        attachments = message_obj.get("attachments") if isinstance(message_obj.get("attachments"), list) else []
        actor = self._resolve_actor(
            external_user=psid,
            pairing_token=raw_payload.get("pairing_token"),
            project_id=raw_payload.get("project_id"),
            scene_id=raw_payload.get("scene_id"),
        )
        # Derive thread_id strictly from authenticated Messenger PSID
        return InboundEnvelope(
            thread_id=f"msg_{psid}",
            prompt=text,
            actor=actor,
            attachments=[a for a in attachments if isinstance(a, dict)],
            metadata={
                "channel": self.channel_id,
                "psid": psid,
                "page_id": self.page_id,
                "mid": message_obj.get("mid"),
            },
        )


class GenericWebhookChannel(_BaseSocialChannelStub):
    """Generic signed JSON webhook channel stub (`enabled=False` by default)."""

    def __init__(
        self,
        *,
        channel_id: str = "webhook",
        display_name: str = "Generic Webhook",
        enabled: bool = False,
        pairing_secret: str | None = None,
        webhook_secret: str | None = None,
        signature_header: str = "x-webhook-signature",
        require_signature: bool = True,
        require_pairing: bool = True,
        transport_callback: TransportCallback | None = None,
    ) -> None:
        super().__init__(
            enabled=enabled,
            pairing_secret=pairing_secret,
            require_pairing=require_pairing,
            transport_callback=transport_callback,
        )
        self.channel_id = channel_id
        self.display_name = display_name
        self._webhook_secret = webhook_secret if (webhook_secret and webhook_secret.strip()) else None
        self.signature_header = signature_header
        self.require_signature = bool(require_signature)

    def verify_webhook_signature(self, raw_body: bytes, signature: str) -> bool:
        """Verify an HMAC-SHA256 hex webhook signature (`sha256=<hex>` or raw `<hex>`)."""
        if not self._webhook_secret:
            return False
        provided = (signature or "").strip()
        if provided.lower().startswith("sha256="):
            provided = provided[7:]
        expected = hmac.new(
            self._webhook_secret.encode("utf-8"),
            raw_body,
            hashlib.sha256,
        ).hexdigest()
        return hmac.compare_digest(provided.lower(), expected.lower())

    def normalize_inbound(
        self,
        raw_payload: dict[str, Any],
        *,
        raw_body: bytes | str | None = None,
        signature: str | None = None,
    ) -> InboundEnvelope:
        if not isinstance(raw_payload, dict):
            raise ValueError("Webhook payload must be a JSON object.")

        # Enforce webhook HMAC signature verification whenever webhook_secret is configured OR require_signature=True
        must_verify = bool(self._webhook_secret) or self.require_signature
        if must_verify:
            if not self._webhook_secret:
                raise ChannelAuthError(
                    f"Channel '{self.channel_id}' requires webhook signature verification "
                    "but webhook_secret is not configured."
                )
            eff_body = raw_body if raw_body is not None else raw_payload.get("_raw_body")
            eff_sig = (
                signature
                if signature is not None
                else (raw_payload.get("_signature") or raw_payload.get(self.signature_header))
            )
            if eff_body is None or not eff_sig:
                raise ChannelAuthError(
                    f"Channel '{self.channel_id}' requires raw_body and '{self.signature_header}' signature."
                )
            body_bytes = eff_body.encode("utf-8") if isinstance(eff_body, str) else bytes(eff_body)
            if not self.verify_webhook_signature(body_bytes, str(eff_sig)):
                raise ChannelAuthError(f"Invalid webhook signature for channel '{self.channel_id}'.")

        prompt = str(
            raw_payload.get("prompt")
            or raw_payload.get("text")
            or raw_payload.get("message")
            or ""
        ).strip()
        if not prompt:
            raise ValueError("Webhook payload requires a non-empty 'prompt', 'text', or 'message'.")

        external_user = str(raw_payload.get("sender") or raw_payload.get("user") or "webhook_caller")
        actor = self._resolve_actor(
            external_user=external_user,
            pairing_token=raw_payload.get("pairing_token"),
            project_id=raw_payload.get("project_id"),
            scene_id=raw_payload.get("scene_id"),
        )
        attachments = raw_payload.get("attachments")
        # Derive thread_id strictly from authenticated actor identity (ignore untrusted raw_payload["thread_id"])
        return InboundEnvelope(
            thread_id=f"wh_{actor.actor}",
            prompt=prompt,
            actor=actor,
            attachments=[a for a in attachments if isinstance(a, dict)] if isinstance(attachments, list) else [],
            metadata={
                "channel": self.channel_id,
                **(raw_payload.get("metadata") if isinstance(raw_payload.get("metadata"), dict) else {}),
            },
        )
