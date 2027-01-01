"""Preview, Component Library, Template Library & Portable Download Staging Service.

Enforces the non-destructive staging invariant:
  AI -> PreviewBundle (staged) -> Explicit User Action:
    - Apply to Live Scene (`RiskLevel.MUTATE` + `always_preview_before_live_apply`)
    - Save to Design Component Library (`RiskLevel.MUTATE`)
    - Save to Plant Template Library (`RiskLevel.MUTATE`)
    - Download (`json`, `svg`, `glb`, `png`, `zip`)
"""

from __future__ import annotations

import base64
import io
import json
import re
import zipfile
from pathlib import Path
from typing import Any

from ..adapters.merge_scada_client import MergeScadaBridgeClient
from ..domain.contracts import (
    ActorContext,
    GeneratedAsset,
    PreviewBundle,
    QualityScorecard,
    RiskLevel,
    SceneBlueprint,
    utc_now_iso,
)
from ..harness.policy_gate import PolicyGate
from ..memory.store import MemoryManager


class PreviewNotFoundError(KeyError):
    """Raised when a preview_id does not exist in memory."""


class PreviewPolicyError(PermissionError):
    """Raised when IEC 62443 RBAC or preview-before-apply policy blocks an action."""


class PreviewExportError(ValueError):
    """Raised when a requested export format is disallowed or unavailable for the preview."""


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "design").lower()).strip("-")
    return slug[:48] or "design"


def sanitize_export_filename(name: str | None, default: str = "export") -> str:
    """Sanitize export/archive filenames against path traversal and header injection."""
    raw = str(name or "").replace("\\", "/")
    base = Path(raw).name
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).lstrip("._-")
    if not cleaned:
        return default
    return cleaned[:96]


class PreviewStagingService:
    """Manages staged PreviewBundles and policy-gated Apply / Library / Template / Download flows."""

    def __init__(
        self,
        memory: MemoryManager,
        scada_client: MergeScadaBridgeClient,
        policy_gate: PolicyGate,
    ) -> None:
        self.memory = memory
        self.scada_client = scada_client
        self.policy_gate = policy_gate

    def stage_preview(
        self,
        *,
        thread_id: str,
        task_id: str,
        title: str,
        summary: str,
        blueprint: SceneBlueprint,
        assets: list[GeneratedAsset],
        scorecard: QualityScorecard,
        hill_climb_history: list[dict[str, Any]] | None = None,
        project_id: str | None = None,
        scene_id: str | None = None,
        kind: str = "scene_blueprint",
    ) -> PreviewBundle:
        """Create and persist a non-destructive `PreviewBundle` in MemoryManager."""
        bundle = PreviewBundle(
            thread_id=thread_id,
            task_id=task_id,
            project_id=project_id,
            scene_id=scene_id,
            title=title,
            summary=summary,
            kind=kind,  # type: ignore[arg-type]
            blueprint=blueprint,
            assets=assets,
            scorecard=scorecard,
            hill_climb_history=list(hill_climb_history or []),
            status="staged",
        )
        return self.memory.stage_preview(bundle)

    def get_preview(self, preview_id: str) -> PreviewBundle | None:
        return self.memory.get_preview(preview_id)

    def list_previews(self, thread_id: str | None = None, limit: int = 50) -> list[PreviewBundle]:
        return self.memory.list_previews(thread_id=thread_id, limit=limit)

    def _require_preview(self, preview_id: str) -> PreviewBundle:
        preview = self.memory.get_preview(preview_id)
        if preview is None:
            raise PreviewNotFoundError(f"Preview '{preview_id}' not found.")
        return preview

    # ------------------------------------------------------------------
    # Policy-Gated Mutations (Engineer / Admin only)
    # ------------------------------------------------------------------

    async def apply_to_scene(
        self,
        preview_id: str,
        actor: ActorContext,
        *,
        mode: str = "merge",
        project_id: str | None = None,
        scene_id: str | None = None,
        comment: str | None = None,
    ) -> dict[str, Any]:
        """Enforce RBAC + preview-before-apply gate and commit blueprint to live MERGE SCADA scene."""
        preview = self._require_preview(preview_id)

        allowed, reason = self.policy_gate.check_live_apply(
            actor,
            preview_staged=(preview.status in {"staged", "applied", "saved_library", "saved_template"}),
            explicit_user_approval=True,
            risk=RiskLevel.MUTATE,
        )
        if not allowed:
            raise PreviewPolicyError(reason)

        target_project = project_id or preview.project_id or actor.project_id
        target_scene = scene_id or preview.scene_id or actor.scene_id
        bridge_res = await self.scada_client.apply_blueprint(
            project_id=target_project,
            scene_id=target_scene,
            blueprint=preview.blueprint.model_dump(mode="json"),
            mode=mode,
            comment=comment or f"Applied from Design Builder AI Preview {preview_id}",
            actor=actor,
        )

        if bridge_res.get("ok"):
            updated = self.memory.update_preview_status(preview_id, "applied")
            return {
                "ok": True,
                "preview_id": preview_id,
                "status": updated.status if updated else "applied",
                "mode": mode,
                "project_id": target_project,
                "scene_id": target_scene,
                "bridge": bridge_res,
            }

        return {
            "ok": False,
            "preview_id": preview_id,
            "status": preview.status,
            "error": bridge_res.get("error", "Failed to apply blueprint to MERGE SCADA bridge."),
            "bridge": bridge_res,
        }

    async def save_to_design_library(
        self,
        preview_id: str,
        actor: ActorContext,
        *,
        component_name: str | None = None,
        category: str = "ai-generated",
    ) -> dict[str, Any]:
        """Enforce RBAC and save generated SVG/GLB/PNG assets to MERGE Component Library."""
        preview = self._require_preview(preview_id)
        allowed, reason = self.policy_gate.is_role_authorized(actor, RiskLevel.MUTATE)
        if not allowed:
            raise PreviewPolicyError(reason)

        name = (component_name or preview.title or "AI SCADA Component").strip()
        slug = _slugify(name)
        svg_asset = next((a for a in preview.assets if a.kind == "svg"), None)
        glb_asset = next((a for a in preview.assets if a.kind == "glb"), None)
        png_asset = next((a for a in preview.assets if a.kind == "png"), None)

        payload: dict[str, Any] = {
            "name": name,
            "slug": slug,
            "category": category,
            "preview_id": preview_id,
            "defaultWidth": 148,
            "defaultHeight": 122,
            "defaultDepth": 100,
            "svg": svg_asset.content_text if svg_asset else None,
            "glb_base64": glb_asset.content_base64 if glb_asset else None,
            "thumbnail_png_base64": png_asset.content_base64 if png_asset else None,
            "faceplate": preview.blueprint.faceplates[0].model_dump(mode="json")
            if preview.blueprint.faceplates
            else None,
            "metadata": {
                "source": "design_builder_ai",
                "quality_score": preview.scorecard.total_score,
                "asset_count": len(preview.assets),
            },
        }

        bridge_res = await self.scada_client.save_to_design_library(payload, actor=actor)
        if bridge_res.get("ok"):
            updated = self.memory.update_preview_status(preview_id, "saved_library")
            return {
                "ok": True,
                "preview_id": preview_id,
                "status": updated.status if updated else "saved_library",
                "component_name": name,
                "slug": slug,
                "bridge": bridge_res,
            }

        return {
            "ok": False,
            "preview_id": preview_id,
            "status": preview.status,
            "error": bridge_res.get("error", "Failed to save component to Design Library."),
            "bridge": bridge_res,
        }

    async def save_to_template_library(
        self,
        preview_id: str,
        actor: ActorContext,
        *,
        template_name: str | None = None,
        category: str = "ai-generated",
    ) -> dict[str, Any]:
        """Enforce RBAC and save verified blueprint to MERGE Plant Template Library."""
        preview = self._require_preview(preview_id)
        allowed, reason = self.policy_gate.is_role_authorized(actor, RiskLevel.MUTATE)
        if not allowed:
            raise PreviewPolicyError(reason)

        name = (template_name or preview.title or "AI SCADA Template").strip()
        slug = _slugify(name)
        png_asset = next((a for a in preview.assets if a.kind == "png"), None)

        payload: dict[str, Any] = {
            "name": name,
            "slug": slug,
            "category": category,
            "description": preview.summary,
            "preview_id": preview_id,
            "blueprint": preview.blueprint.model_dump(mode="json"),
            "scorecard": preview.scorecard.model_dump(mode="json"),
            "thumbnail_png_base64": png_asset.content_base64 if png_asset else None,
        }

        bridge_res = await self.scada_client.save_to_template_library(payload, actor=actor)
        if bridge_res.get("ok"):
            updated = self.memory.update_preview_status(preview_id, "saved_template")
            return {
                "ok": True,
                "preview_id": preview_id,
                "status": updated.status if updated else "saved_template",
                "template_name": name,
                "category": category,
                "bridge": bridge_res,
            }

        return {
            "ok": False,
            "preview_id": preview_id,
            "status": preview.status,
            "error": bridge_res.get("error", "Failed to save template to Template Library."),
            "bridge": bridge_res,
        }

    # ------------------------------------------------------------------
    # Portable Export / Download (`json`, `svg`, `glb`, `png`, `zip`)
    # ------------------------------------------------------------------

    def export_preview(self, preview_id: str, fmt: str) -> tuple[bytes, str, str]:
        """Export staged preview in requested format. Returns `(bytes, mime_type, filename)`."""
        preview = self._require_preview(preview_id)
        norm_fmt = (fmt or "").strip().lower().lstrip(".")

        allowed, reason = self.policy_gate.is_export_format_allowed(norm_fmt)
        if not allowed:
            raise PreviewExportError(reason)

        slug = _slugify(preview.title)

        if norm_fmt == "json":
            payload = json.dumps(preview.model_dump(mode="json"), ensure_ascii=False, indent=2)
            fname = sanitize_export_filename(f"{slug}-{preview_id}.json", default="preview.json")
            return payload.encode("utf-8"), "application/json", fname

        if norm_fmt == "svg":
            svg_asset = next((a for a in preview.assets if a.kind == "svg"), None)
            if svg_asset is None:
                raise PreviewExportError(f"Preview '{preview_id}' does not contain an SVG asset.")
            if svg_asset.content_text is not None:
                raw = svg_asset.content_text.encode("utf-8")
            elif svg_asset.content_base64:
                raw = base64.b64decode(svg_asset.content_base64)
            else:
                raise PreviewExportError(f"SVG asset '{svg_asset.filename}' has empty content.")
            fname = sanitize_export_filename(svg_asset.filename or f"{slug}.svg", default=f"{slug}.svg")
            return raw, "image/svg+xml", fname

        if norm_fmt == "glb":
            glb_asset = next((a for a in preview.assets if a.kind == "glb"), None)
            if glb_asset is None or not glb_asset.content_base64:
                raise PreviewExportError(f"Preview '{preview_id}' does not contain a GLB 3D asset.")
            fname = sanitize_export_filename(glb_asset.filename or f"{slug}.glb", default=f"{slug}.glb")
            return base64.b64decode(glb_asset.content_base64), "model/gltf-binary", fname

        if norm_fmt == "png":
            png_asset = next((a for a in preview.assets if a.kind == "png"), None)
            if png_asset is None or not png_asset.content_base64:
                raise PreviewExportError(f"Preview '{preview_id}' does not contain a PNG preview asset.")
            fname = sanitize_export_filename(png_asset.filename or f"{slug}-preview.png", default=f"{slug}-preview.png")
            return base64.b64decode(png_asset.content_base64), "image/png", fname

        if norm_fmt == "zip":
            buf = io.BytesIO()
            sanitized_assets = [
                (a, sanitize_export_filename(a.filename, default=f"asset-{idx}.{a.kind}"))
                for idx, a in enumerate(preview.assets, start=1)
            ]
            template_doc = {
                "schemaVersion": "1.0",
                "exportedAt": utc_now_iso(),
                "previewId": preview.preview_id,
                "name": preview.title,
                "summary": preview.summary,
                "kind": preview.kind,
                "category": "ai-generated",
                "blueprint": preview.blueprint.model_dump(mode="json"),
                "assets": [
                    {
                        "asset_id": a.asset_id,
                        "kind": a.kind,
                        "name": a.name,
                        "filename": f"assets/{safe_fname}",
                        "mime_type": a.mime_type,
                        "metadata": a.metadata,
                    }
                    for a, safe_fname in sanitized_assets
                ],
            }
            with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr(
                    "blueprint.json",
                    json.dumps(preview.blueprint.model_dump(mode="json"), ensure_ascii=False, indent=2),
                )
                zf.writestr(
                    "template.json",
                    json.dumps(template_doc, ensure_ascii=False, indent=2),
                )
                zf.writestr(
                    "scorecard.json",
                    json.dumps(
                        {
                            "scorecard": preview.scorecard.model_dump(mode="json"),
                            "hill_climb_history": preview.hill_climb_history,
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                )
                seen_arcnames: set[str] = set()
                for idx, (asset, safe_fname) in enumerate(sanitized_assets, start=1):
                    arcname = f"assets/{safe_fname}"
                    if arcname in seen_arcnames:
                        arcname = f"assets/{idx}-{safe_fname}"
                    seen_arcnames.add(arcname)
                    if asset.kind == "svg" and asset.content_text is not None:
                        zf.writestr(arcname, asset.content_text.encode("utf-8"))
                    elif asset.content_base64:
                        zf.writestr(arcname, base64.b64decode(asset.content_base64))
            zip_fname = sanitize_export_filename(f"{slug}-{preview_id}-bundle.zip", default="bundle.zip")
            return buf.getvalue(), "application/zip", zip_fname

        raise PreviewExportError(f"Unsupported export format '{norm_fmt}'.")
