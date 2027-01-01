"""Async HTTP Client Adapter to MERGE AI SCADA SYSTEM BUILDER Node.js Bridge.

Maintains strict separation: Design Builder AI NEVER touches MERGE SCADA SQLite files directly.
All catalog lookups, project comm tag queries, faceplate contract queries, scene commits,
component library saves, and template library saves go cleanly through HTTP/MCP bridge APIs.
"""

from __future__ import annotations

import os
import re
from typing import Any
from urllib.parse import quote

import httpx

from ..domain.contracts import ActorContext
from ..domain.policies import redact_secrets

_VALID_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._:@-]{1,128}$")


def _redact_obj(value: Any, extra_secrets: list[str]) -> Any:
    if isinstance(value, str):
        return redact_secrets(value, extra_secrets)
    if isinstance(value, list):
        return [_redact_obj(v, extra_secrets) for v in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k), extra_secrets): _redact_obj(v, extra_secrets) for k, v in value.items()}
    return value


class MergeScadaBridgeClient:
    def __init__(self, base_url: str | None = None, timeout_seconds: float = 15.0) -> None:
        self.base_url = (base_url or os.getenv("MERGE_SCADA_URL") or "http://127.0.0.1:4700").rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.bridge_token = os.getenv("DESIGN_AGENT_BRIDGE_TOKEN", "").strip()

    def _extra_secrets(self) -> list[str]:
        return [self.bridge_token] if self.bridge_token else []

    def _headers(self, actor: ActorContext | None = None) -> dict[str, str]:
        a = actor or ActorContext()
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "x-user-role": a.role,
            "x-user-actor": a.actor,
            "x-user-is-admin": "true" if a.is_admin else "false",
            "x-ngx-role": a.role,
        }
        if self.bridge_token:
            headers["x-design-agent-bridge-token"] = self.bridge_token
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        actor: ActorContext | None = None,
    ) -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        secrets = self._extra_secrets()
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                resp = await client.request(
                    method,
                    url,
                    params=params,
                    json=json_body,
                    headers=self._headers(actor),
                )
                try:
                    data = resp.json()
                except Exception:
                    data = {"raw": redact_secrets(resp.text[:500], secrets)}
                if resp.status_code >= 400:
                    safe_data = _redact_obj(data, secrets)
                    err_msg = str(safe_data.get("error") or safe_data.get("message") or f"HTTP {resp.status_code}") if isinstance(safe_data, dict) else f"HTTP {resp.status_code}"
                    return {
                        "ok": False,
                        "status": resp.status_code,
                        "error": redact_secrets(err_msg, secrets),
                        "data": safe_data,
                    }
                if isinstance(data, dict):
                    data.setdefault("ok", True)
                    return data
                return {"ok": True, "data": data}
        except Exception as exc:
            return {
                "ok": False,
                "status": 503,
                "error": redact_secrets(f"MERGE SCADA bridge unreachable ({url}): {exc}", secrets),
            }

    # --- Device Knowledge Catalog (Read-Only) ---
    async def search_catalog_devices(self, query: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/design-agent-bridge/catalog/devices",
            params={"q": query, "limit": limit},
            actor=actor,
        )

    async def get_catalog_registers(self, device_query: str, actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/design-agent-bridge/catalog/registers",
            params={"device": device_query},
            actor=actor,
        )

    # --- Project Comm Devices & Tag Mappings (Read-Only) ---
    async def get_project_comm_tags(self, project_id: str, actor: ActorContext | None = None) -> dict[str, Any]:
        encoded, err = self._encode_path_segment(project_id, "project_id")
        if err is not None:
            return err
        return await self._request(
            "GET",
            f"/api/design-agent-bridge/projects/{encoded}/comm",
            actor=actor,
        )

    # --- Faceplate Domain Contracts (Read-Only) ---
    async def get_faceplate_contracts(self, actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request("GET", "/api/design-agent-bridge/faceplate-contracts", actor=actor)

    # --- Design Studio Scene Read / Atomic Apply ---
    async def get_scene(self, project_id: str | None = None, scene_id: str | None = None, actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/design-agent-bridge/scene",
            params={"projectId": project_id or "", "sceneId": scene_id or ""},
            actor=actor,
        )

    async def apply_blueprint(
        self,
        *,
        project_id: str | None,
        scene_id: str | None,
        blueprint: dict[str, Any],
        mode: str = "merge",
        comment: str = "Applied from Design Builder AI Preview",
        actor: ActorContext | None = None,
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/api/design-agent-bridge/apply-blueprint",
            json_body={
                "projectId": project_id,
                "sceneId": scene_id,
                "blueprint": blueprint,
                "mode": mode,
                "comment": comment,
            },
            actor=actor,
        )

    # --- Component Library & Template Library Reads & Saves ---
    @staticmethod
    def _encode_path_segment(raw_value: str, label: str) -> tuple[str | None, dict[str, Any] | None]:
        val = str(raw_value or "").strip()
        if (
            not val
            or val in {".", ".."}
            or val.startswith(".")
            or ".." in val
            or "/" in val
            or "\\" in val
            or not _VALID_SEGMENT_RE.match(val)
        ):
            return None, {"ok": False, "status": 400, "error": f"Invalid {label} format."}
        return quote(val, safe=""), None

    async def search_components(
        self,
        query: str = "",
        category: str = "",
        limit: int = 30,
        actor: ActorContext | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"q": query, "limit": limit}
        if category:
            params["category"] = category
        return await self._request(
            "GET",
            "/api/design-agent-bridge/components",
            params=params,
            actor=actor,
        )

    async def get_component(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
        encoded, err = self._encode_path_segment(id_or_slug, "component id_or_slug")
        if err is not None:
            return err
        return await self._request(
            "GET",
            f"/api/design-agent-bridge/components/{encoded}",
            actor=actor,
        )

    async def search_templates(
        self,
        query: str = "",
        category: str = "",
        limit: int = 25,
        actor: ActorContext | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"q": query, "limit": limit}
        if category:
            params["category"] = category
        return await self._request(
            "GET",
            "/api/design-agent-bridge/templates",
            params=params,
            actor=actor,
        )

    async def get_template(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
        encoded, err = self._encode_path_segment(id_or_slug, "template id_or_slug")
        if err is not None:
            return err
        return await self._request(
            "GET",
            f"/api/design-agent-bridge/templates/{encoded}",
            actor=actor,
        )

    async def save_to_design_library(self, payload: dict[str, Any], actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/api/design-agent-bridge/library/save-component",
            json_body=payload,
            actor=actor,
        )

    async def save_to_template_library(self, payload: dict[str, Any], actor: ActorContext | None = None) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/api/design-agent-bridge/library/save-template",
            json_body=payload,
            actor=actor,
        )
