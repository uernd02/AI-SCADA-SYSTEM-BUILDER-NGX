"""Agent2Agent (A2A) Protocol Adapter — Standard Agent Card & Task Envelope Normalization.

Implements `InteropProtocolPort` so external agent platforms can discover Design Builder AI
via `/.well-known/agent.json` and submit tasks using A2A JSON-RPC or REST task payloads.

Security guarantees:
- Fail-closed RBAC default: defaults to `ActorContext(actor="anonymous", role="viewer", is_admin=False)`
  when no authenticated `default_actor` is supplied by the server transport.
- Recursively redacts secrets from `message_text` and `artifacts` in all formatted responses.
"""

from __future__ import annotations

from typing import Any

from ..domain.contracts import ActorContext, InboundEnvelope, new_id, utc_now_iso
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


DEFAULT_A2A_SKILLS: list[dict[str, Any]] = [
    {
        "id": "scada-isa101-layout",
        "name": "ISA-101 High-Performance SCADA Layout",
        "description": "Design 2D/3D P&ID and HMI layouts with layered ISA-101 styling and non-destructive preview.",
        "tags": ["scada", "hmi", "isa101", "2d", "3d"],
    },
    {
        "id": "vfd-faceplate-binding",
        "name": "VFD & Equipment Faceplate Binding",
        "description": "Bind KPIs and IEC 62443 write-guarded command/setpoint slots to verified device tags.",
        "tags": ["vfd", "faceplate", "modbus", "opcua", "iec62443"],
    },
    {
        "id": "svg-industrial-symbol",
        "name": "Industrial SVG Symbol Generation",
        "description": "Generate sanitized, viewBox-compliant animated industrial SVG symbols.",
        "tags": ["svg", "symbol", "hmi"],
    },
    {
        "id": "robotics-3d-cad",
        "name": "3D Robotics & Industrial GLB Generation",
        "description": "Generate 3D industrial equipment and robotics cell GLB meshes.",
        "tags": ["3d", "glb", "robotics", "cad"],
    },
]


class A2AProtocolAdapter:
    """Agent2Agent (A2A) protocol adapter implementing `InteropProtocolPort`."""

    protocol_id: str = "a2a"
    display_name: str = "Agent2Agent (A2A)"
    version: str = "0.2.0"

    def __init__(
        self,
        *,
        agent_name: str = "MERGE Design Builder AI",
        description: str = (
            "Standalone Multi-Agent SCADA Design Builder AI for ISA-101 HMI layouts, "
            "IEC 62443 write-guarded faceplates, 2D SVG symbols, and 3D digital twins."
        ),
        base_url: str = "http://127.0.0.1:8787",
        agent_version: str = "1.0.0",
        skills: list[dict[str, Any]] | None = None,
    ) -> None:
        self.agent_name = agent_name
        self.description = description
        self.base_url = base_url.rstrip("/")
        self.agent_version = agent_version
        self.skills = list(skills if skills is not None else DEFAULT_A2A_SKILLS)

    def describe(self) -> dict[str, Any]:
        return {
            "protocol_id": self.protocol_id,
            "display_name": self.display_name,
            "version": self.version,
            "agent_name": self.agent_name,
            "endpoints": {
                "agent_card": "/.well-known/agent.json",
                "tasks": "/api/design-agent/a2a/tasks",
            },
            "skill_count": len(self.skills),
        }

    def get_agent_card(self, base_url: str | None = None) -> dict[str, Any]:
        """Return standard A2A `/.well-known/agent.json` Agent Card."""
        root = (base_url or self.base_url).rstrip("/")
        return {
            "name": self.agent_name,
            "description": self.description,
            "url": f"{root}/api/design-agent/a2a/tasks",
            "version": self.agent_version,
            "protocolVersion": self.version,
            "capabilities": {
                "streaming": True,
                "pushNotifications": False,
                "stateTransitionHistory": True,
            },
            "authentication": {
                "schemes": ["bearer", "session"],
            },
            "defaultInputModes": ["text", "application/json"],
            "defaultOutputModes": ["text", "application/json"],
            "skills": self.skills,
        }

    def normalize_task_request(
        self,
        payload: dict[str, Any],
        *,
        default_actor: ActorContext | None = None,
    ) -> InboundEnvelope:
        """Normalize an A2A `tasks/send` (JSON-RPC or direct REST) payload into `InboundEnvelope`."""
        if not isinstance(payload, dict):
            raise ValueError("A2A task payload must be a JSON object.")

        rpc_id = payload.get("id") if payload.get("jsonrpc") == "2.0" else None
        params = payload.get("params") if isinstance(payload.get("params"), dict) else payload

        message = params.get("message") if isinstance(params.get("message"), dict) else {}
        parts = message.get("parts") if isinstance(message.get("parts"), list) else []

        text_segments: list[str] = []
        attachments: list[dict[str, Any]] = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            part_type = str(part.get("type") or "").lower()
            if part_type == "text" or ("text" in part and not part_type):
                txt = str(part.get("text") or "").strip()
                if txt:
                    text_segments.append(txt)
            elif part_type in {"file", "data", "image"}:
                attachments.append(part)

        prompt = "\n".join(text_segments).strip()
        if not prompt:
            prompt = str(params.get("prompt") or params.get("input") or "").strip()
        if not prompt:
            raise ValueError("A2A task request must contain a non-empty text prompt in message.parts or prompt.")

        raw_meta = params.get("metadata") if isinstance(params.get("metadata"), dict) else {}
        # Fail-closed default RBAC when no authenticated actor is supplied by server transport
        base_actor = default_actor or ActorContext(actor="anonymous", role="viewer", is_admin=False)
        actor = base_actor.model_copy(
            update={
                "channel": "a2a",
                "project_id": base_actor.project_id or raw_meta.get("project_id"),
                "scene_id": base_actor.scene_id or raw_meta.get("scene_id"),
                "zone_id": base_actor.zone_id or raw_meta.get("zone_id"),
            }
        )

        thread_id = str(
            params.get("sessionId")
            or params.get("thread_id")
            or raw_meta.get("thread_id")
            or new_id("thr")
        )
        task_id = str(
            params.get("id")
            or params.get("taskId")
            or params.get("task_id")
            or new_id("tsk")
        )

        metadata = {
            **raw_meta,
            "source_protocol": "a2a",
            "a2a_method": payload.get("method", "tasks/send"),
        }
        if rpc_id is not None:
            metadata["a2a_rpc_id"] = rpc_id

        return InboundEnvelope(
            thread_id=thread_id,
            task_id=task_id,
            prompt=prompt,
            actor=actor,
            attachments=attachments,
            model_profile=raw_meta.get("model_profile"),
            provider_override=raw_meta.get("provider_override"),
            model_override=raw_meta.get("model_override"),
            metadata=metadata,
        )

    def format_task_response(
        self,
        envelope: InboundEnvelope,
        *,
        status: str = "completed",
        message_text: str = "",
        artifacts: list[dict[str, Any]] | None = None,
        rpc_id: Any = None,
    ) -> dict[str, Any]:
        """Format an A2A Task response with recursive secret redaction across text & artifacts."""
        safe_artifacts = _redact_recursive(artifacts or [])
        task_obj = {
            "id": envelope.task_id,
            "sessionId": envelope.thread_id,
            "status": {
                "state": status,
                "message": {
                    "role": "agent",
                    "parts": [{"type": "text", "text": redact_secrets(message_text)}],
                },
                "timestamp": utc_now_iso(),
            },
            "artifacts": safe_artifacts,
        }
        if rpc_id is not None:
            return {"jsonrpc": "2.0", "id": rpc_id, "result": task_obj}
        return task_obj
