"""FastAPI Transport Layer — Clean DI App Factory wiring all Design Builder AI layers.

Zero module-level mutable globals: every component is constructed cleanly inside
`create_app(...)` and attached to `app.state.container`.

Security Invariants:
  - Fail-closed ActorContext (`anonymous` / `viewer` / `is_admin=False`).
  - Privilege fields are NEVER accepted from JSON request bodies; identity comes solely
    from verified proxy headers (`x-user-role`/`x-ngx-role`, `x-user-actor`, `x-user-is-admin`).
  - When `DESIGN_AGENT_BRIDGE_TOKEN` (or `bridge_token`) is configured, an HTTP middleware
    rejects every route except `GET /health` with `401 Unauthorized` unless
    `x-design-agent-bridge-token` matches via constant-time `hmac.compare_digest`.
  - Control-plane endpoints (`/api/v1/models/config`, `/api/v1/models/secrets`,
    `/api/v1/skills/reload`, `/api/v1/rules/reload`) strictly require admin RBAC.
  - CORS never pairs wildcard origins with `allow_credentials=True`.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from ..adapters.generators import GlbCadRoboticsGenerator, PngPreviewRenderer, SvgAssetGenerator
from ..adapters.merge_scada_client import MergeScadaBridgeClient
from ..channels.gateway import ChannelGateway
from ..domain.contracts import ActorContext, InboundEnvelope, RiskLevel, new_id
from ..domain.policies import ADMIN_ROLES, normalize_role, redact_secrets
from ..graph.design_graph import DesignGraphEngine
from ..harness.engine import AgentHarness
from ..memory.sqlite_episodic import SqliteMemoryStore
from ..memory.store import MemoryManager
from ..memory.vector_store import HybridVectorStore
from ..orchestrator.preview_staging import (
    PreviewExportError,
    PreviewNotFoundError,
    PreviewPolicyError,
    PreviewStagingService,
    sanitize_export_filename,
)
from ..orchestrator.task_orchestrator import TaskOrchestrator
from ..protocols.a2a_adapter import A2AProtocolAdapter
from ..protocols.mcp_adapter import McpProtocolAdapter
from ..protocols.openai_compat_adapter import OpenAICompatProtocolAdapter
from ..protocols.registry import ProtocolRegistry
from ..router.intent_router import IntentRouter
from ..router.model_router import LiteLLMModelRouter
from ..router.route_loader import RouteLoader
from ..rules_engine.loader import RulesLoader
from ..skills_loader.registry import SkillRegistry
from ..swarm.registry import SwarmRegistry
from ..tools.asset_tools import register_asset_tools
from ..tools.registry import UnifiedToolRegistry
from ..tools.scada_tools import register_scada_tools


# ---------------------------------------------------------------------------
# Request DTOs (Strictly ZERO privilege/role/is_admin override fields!)
# ---------------------------------------------------------------------------


class TaskSubmitRequest(BaseModel):
    prompt: str = Field(..., min_length=1)
    thread_id: str | None = None
    project_id: str | None = None
    scene_id: str | None = None
    zone_id: str | None = None
    channel: str = "web_studio"
    attachments: list[dict[str, Any]] = Field(default_factory=list)
    model_profile: str | None = None
    provider_override: str | None = None
    model_override: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ThreadCreateRequest(BaseModel):
    title: str | None = None
    project_id: str | None = None
    scene_id: str | None = None


class ThreadUpdateRequest(BaseModel):
    title: str | None = None
    is_pinned: bool | None = None


class PreviewApplyRequest(BaseModel):
    mode: str = "merge"
    project_id: str | None = None
    scene_id: str | None = None
    comment: str | None = None


class SaveLibraryRequest(BaseModel):
    component_name: str | None = None
    category: str = "ai-generated"


class SaveTemplateRequest(BaseModel):
    template_name: str | None = None
    category: str = "ai-generated"


class ModelConfigUpdateRequest(BaseModel):
    provider_id: str | None = None
    patch: dict[str, Any] | None = None
    default_profile: str | None = None


class ModelSecretRequest(BaseModel):
    provider_id: str
    api_key: str = ""


# ---------------------------------------------------------------------------
# Dependency Container
# ---------------------------------------------------------------------------


@dataclass
class DesignAgentContainer:
    base_dir: Path
    data_dir: Path
    bridge_token: str
    harness: AgentHarness
    rules_loader: RulesLoader
    skill_registry: SkillRegistry
    route_loader: RouteLoader
    intent_router: IntentRouter
    model_router: LiteLLMModelRouter
    memory: MemoryManager
    scada_client: MergeScadaBridgeClient
    tool_registry: UnifiedToolRegistry
    swarm_registry: SwarmRegistry
    preview_staging: PreviewStagingService
    graph_engine: DesignGraphEngine
    orchestrator: TaskOrchestrator
    protocol_registry: ProtocolRegistry
    mcp_adapter: McpProtocolAdapter
    a2a_adapter: A2AProtocolAdapter
    openai_adapter: OpenAICompatProtocolAdapter
    channel_gateway: ChannelGateway


def _resolve_base_dir(base_dir: str | Path | None) -> Path:
    if base_dir is not None:
        return Path(base_dir).resolve()
    # src/design_agent/transport/api.py -> parents[3] == services/design-agent
    return Path(__file__).resolve().parents[3]


def _resolve_cors_settings() -> tuple[list[str], bool]:
    raw = os.getenv("DESIGN_AGENT_CORS_ORIGINS", "").strip()
    if raw:
        origins = [o.strip() for o in raw.split(",") if o.strip() and o.strip() != "*"]
        if origins:
            return origins, True
    return ["http://127.0.0.1:4700", "http://localhost:4700"], False


def _extract_actor(
    request: Request,
    *,
    bridge_token: str = "",
    project_id: str | None = None,
    scene_id: str | None = None,
    zone_id: str | None = None,
    channel: str = "web_studio",
) -> ActorContext:
    """Resolve ActorContext strictly from verified headers with fail-closed viewer default.

    Body fields NEVER supply or override role, actor, or admin privileges.
    """
    hdr_project = request.headers.get("x-project-id")
    hdr_scene = request.headers.get("x-scene-id")

    if bridge_token:
        presented = (request.headers.get("x-design-agent-bridge-token") or "").strip()
        if not presented or not hmac.compare_digest(presented, bridge_token):
            return ActorContext(
                actor="anonymous",
                role="viewer",
                is_admin=False,
                channel=channel,
                project_id=project_id or hdr_project,
                scene_id=scene_id or hdr_scene,
                zone_id=zone_id,
            )

    hdr_role = request.headers.get("x-user-role") or request.headers.get("x-ngx-role")
    hdr_actor = request.headers.get("x-user-actor")
    raw_admin = request.headers.get("x-user-is-admin") or ""
    hdr_admin = raw_admin.strip().lower() in {"1", "true", "yes"}

    role = (hdr_role or "viewer").strip() or "viewer"
    actor = (hdr_actor or "anonymous").strip() or "anonymous"

    return ActorContext(
        actor=actor,
        role=role,
        is_admin=hdr_admin,
        channel=channel,
        project_id=project_id or hdr_project,
        scene_id=scene_id or hdr_scene,
        zone_id=zone_id,
    )


def _require_control_plane_access(actor: ActorContext) -> None:
    """Enforce admin RBAC consistently on all control-plane endpoints (standalone & proxy modes)."""
    if not (actor.is_admin or normalize_role(actor.role) in ADMIN_ROLES):
        raise HTTPException(
            status_code=403,
            detail="IEC 62443 RBAC denied: admin privileges are required for this control-plane endpoint.",
        )


def create_app(
    base_dir: str | Path | None = None,
    data_dir: str | Path | None = None,
    *,
    mock_llm: bool = False,
    scada_client: MergeScadaBridgeClient | None = None,
    bridge_token: str | None = None,
) -> FastAPI:
    """Create and wire a standalone, zero-global FastAPI application for Design Builder AI."""
    root_dir = _resolve_base_dir(base_dir)
    resolved_data_dir = Path(data_dir).resolve() if data_dir is not None else (root_dir / "data")
    resolved_data_dir.mkdir(parents=True, exist_ok=True)
    effective_bridge_token = (
        bridge_token.strip()
        if bridge_token is not None
        else os.getenv("DESIGN_AGENT_BRIDGE_TOKEN", "").strip()
    )

    config_dir = root_dir / "config"
    rules_dir = root_dir / "rules"
    skills_dir = root_dir / "skills"

    # 1. Harness, Rules, Skills, Router
    harness = AgentHarness(config_dir / "policies.yaml")
    rules_loader = RulesLoader(rules_dir)
    skill_registry = SkillRegistry(skills_dir)
    route_loader = RouteLoader(config_dir / "routes.yaml")
    intent_router = IntentRouter(route_loader)

    effective_mock = bool(mock_llm) or os.getenv("DESIGN_AGENT_MOCK_LLM", "").strip().lower() in {"1", "true", "yes"}
    model_router = LiteLLMModelRouter(
        config_dir / "models.yaml",
        mock_mode=effective_mock,
        allow_offline_fallback=True,
    )

    # 2. Memory (SQLite WAL + Embedded Qdrant / Hybrid Vector fallback)
    sqlite_store = SqliteMemoryStore(resolved_data_dir / "memory.sqlite")
    vector_store = HybridVectorStore(
        storage_path=resolved_data_dir / "qdrant",
        qdrant_url=os.getenv("QDRANT_URL") or None,
        qdrant_api_key=os.getenv("QDRANT_API_KEY") or None,
    )
    memory = MemoryManager(sqlite_store=sqlite_store, vector_store=vector_store)

    # 3. Tools, Generators & SCADA Bridge Client
    bridge_client = scada_client or MergeScadaBridgeClient()
    svg_gen = SvgAssetGenerator()
    glb_gen = GlbCadRoboticsGenerator()
    png_gen = PngPreviewRenderer()

    tool_registry = UnifiedToolRegistry(policy_gate=harness.policy_gate)
    register_scada_tools(tool_registry, bridge_client, policy_gate=harness.policy_gate)
    register_asset_tools(tool_registry, svg_gen, glb_gen, png_gen)

    # 4. Swarm, Preview Staging, LangGraph Engine, Non-Blocking Multi-Chat Orchestrator
    swarm_registry = SwarmRegistry.create_default()
    preview_staging = PreviewStagingService(
        memory=memory,
        scada_client=bridge_client,
        policy_gate=harness.policy_gate,
    )
    graph_engine = DesignGraphEngine(
        model_router=model_router,
        intent_router=intent_router,
        rules_loader=rules_loader,
        skill_registry=skill_registry,
        memory=memory,
        tool_registry=tool_registry,
        harness=harness,
        swarm_registry=swarm_registry,
        preview_staging=preview_staging,
        checkpoint_sqlite_path=resolved_data_dir / "checkpoints.sqlite",
    )
    task_timeout_s = float(harness.policy_gate.harness_config.get("task_timeout_seconds", 240))
    orchestrator = TaskOrchestrator(
        graph_engine=graph_engine,
        max_concurrent_tasks=harness.max_concurrent_tasks,
        task_timeout_seconds=task_timeout_s,
    )

    # 5. Protocol-Agnostic Interop (MCP, A2A, OpenAI-Compat) & Omni-Channel Gateway
    async def _run_sync_task_for_interop(envelope: InboundEnvelope) -> dict[str, Any]:
        submitted = orchestrator.submit_task(envelope)
        return await orchestrator.wait_for_task(submitted["task_id"], timeout=task_timeout_s)

    mcp_adapter = McpProtocolAdapter(
        tool_registry=tool_registry,
        task_handler=_run_sync_task_for_interop,
    )
    a2a_adapter = A2AProtocolAdapter(
        base_url=os.getenv("DESIGN_AGENT_PUBLIC_URL", "http://127.0.0.1:8787"),
    )
    openai_adapter = OpenAICompatProtocolAdapter()

    protocol_registry = ProtocolRegistry()
    protocol_registry.register(mcp_adapter)
    protocol_registry.register(a2a_adapter)
    protocol_registry.register(openai_adapter)

    channel_gateway = ChannelGateway.create_default()

    container = DesignAgentContainer(
        base_dir=root_dir,
        data_dir=resolved_data_dir,
        bridge_token=effective_bridge_token,
        harness=harness,
        rules_loader=rules_loader,
        skill_registry=skill_registry,
        route_loader=route_loader,
        intent_router=intent_router,
        model_router=model_router,
        memory=memory,
        scada_client=bridge_client,
        tool_registry=tool_registry,
        swarm_registry=swarm_registry,
        preview_staging=preview_staging,
        graph_engine=graph_engine,
        orchestrator=orchestrator,
        protocol_registry=protocol_registry,
        mcp_adapter=mcp_adapter,
        a2a_adapter=a2a_adapter,
        openai_adapter=openai_adapter,
        channel_gateway=channel_gateway,
    )

    @asynccontextmanager
    async def _lifespan(_app: FastAPI):
        yield
        await container.orchestrator.shutdown()
        container.memory.close()

    app = FastAPI(
        title="MERGE Design Builder AI",
        description="Standalone Multi-Agent SCADA Design Builder AI Platform",
        version="1.0.0",
        lifespan=_lifespan,
    )
    app.state.container = container

    # Safe non-wildcard CORS
    cors_origins, cors_allow_credentials = _resolve_cors_settings()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=cors_allow_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Global Bridge-Token Authentication Middleware (when bridge_token is configured)
    @app.middleware("http")
    async def _bridge_token_auth_middleware(request: Request, call_next):
        if container.bridge_token:
            is_health = request.method == "GET" and request.url.path == "/health"
            if not is_health:
                presented = (request.headers.get("x-design-agent-bridge-token") or "").strip()
                if not presented or not hmac.compare_digest(presented, container.bridge_token):
                    return JSONResponse(
                        status_code=401,
                        content={"ok": False, "detail": "Unauthorized: missing or invalid bridge token."},
                    )
        return await call_next(request)

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "service": "merge-design-builder-ai",
            "version": "1.0.0",
            "mock_llm": container.model_router.mock_mode,
            "vector_backend": getattr(container.memory.vector_store, "backend_mode", "unknown"),
            "tools_count": len(container.tool_registry.list_tools()),
            "agents_count": len(container.swarm_registry.list_agents()),
            "protocols": container.protocol_registry.protocol_ids(),
            "channels": [c["channel_id"] for c in container.channel_gateway.list_channels()],
        }

    # ------------------------------------------------------------------
    # Threads & Chat Working Memory
    # ------------------------------------------------------------------

    @app.get("/api/v1/threads")
    async def list_threads(
        project_id: str | None = None,
        limit: int = Query(default=100, ge=1, le=200),
    ) -> dict[str, Any]:
        threads = container.memory.list_threads(limit=limit, project_id=project_id)
        return {"ok": True, "threads": threads}

    @app.post("/api/v1/threads")
    async def create_thread(
        request: Request,
        body: ThreadCreateRequest | None = None,
    ) -> dict[str, Any]:
        payload = body or ThreadCreateRequest()
        actor = _extract_actor(
            request,
            bridge_token=container.bridge_token,
            project_id=payload.project_id,
            scene_id=payload.scene_id,
        )
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)

        clean_title: str | None = None
        if payload.title is not None:
            candidate = " ".join(redact_secrets(payload.title).split()).strip()
            if candidate:
                if len(candidate) > 120:
                    raise HTTPException(
                        status_code=400,
                        detail="Thread title must be at most 120 characters.",
                    )
                clean_title = candidate

        thread_id = new_id("thr")
        thread = container.memory.upsert_thread(
            thread_id,
            title=clean_title or "New Conversation",
            project_id=actor.project_id,
            scene_id=actor.scene_id,
            is_pinned=False,
        )
        return {"ok": True, "thread": thread}

    @app.patch("/api/v1/threads/{thread_id}")
    async def update_thread(
        thread_id: str,
        body: ThreadUpdateRequest,
        request: Request,
    ) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)

        if body.title is None and body.is_pinned is None:
            raise HTTPException(
                status_code=400,
                detail="Provide at least one field to update ('title' or 'is_pinned').",
            )

        try:
            updated = container.memory.update_thread(
                thread_id,
                title=body.title,
                is_pinned=body.is_pinned,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

        if updated is None:
            raise HTTPException(status_code=404, detail=f"Thread '{thread_id}' not found.")
        return {"ok": True, "thread": updated}

    @app.delete("/api/v1/threads/{thread_id}")
    async def delete_thread(thread_id: str, request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)

        if container.memory.get_thread(thread_id) is None:
            raise HTTPException(status_code=404, detail=f"Thread '{thread_id}' not found.")

        cancelled_tasks = container.orchestrator.cancel_thread_tasks(thread_id)
        purged_tasks = container.orchestrator.purge_thread_tasks(thread_id)
        deleted = container.memory.delete_thread(thread_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Thread '{thread_id}' not found.")
        return {
            "ok": True,
            "thread_id": thread_id,
            "deleted": True,
            "cancelled_tasks": cancelled_tasks,
            "purged_tasks": purged_tasks,
        }

    @app.get("/api/v1/threads/{thread_id}/messages")
    async def get_thread_messages(
        thread_id: str,
        limit: int = Query(default=50, ge=1, le=500),
    ) -> dict[str, Any]:
        messages = container.memory.get_working_context(thread_id, limit=limit)
        return {
            "ok": True,
            "thread_id": thread_id,
            "messages": [m.model_dump(mode="json") for m in messages],
        }

    # ------------------------------------------------------------------
    # Non-Blocking Multi-Chat Tasks & SSE Events
    # ------------------------------------------------------------------

    @app.post("/api/v1/tasks")
    async def submit_task(body: TaskSubmitRequest, request: Request) -> dict[str, Any]:
        actor = _extract_actor(
            request,
            bridge_token=container.bridge_token,
            project_id=body.project_id,
            scene_id=body.scene_id,
            zone_id=body.zone_id,
            channel=body.channel,
        )
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)

        env_kwargs: dict[str, Any] = {
            "prompt": body.prompt,
            "actor": actor,
            "attachments": body.attachments,
            "model_profile": body.model_profile,
            "provider_override": body.provider_override,
            "model_override": body.model_override,
            "metadata": body.metadata,
        }
        if body.thread_id:
            env_kwargs["thread_id"] = body.thread_id
        envelope = InboundEnvelope(**env_kwargs)
        status_payload = container.orchestrator.submit_task(envelope)
        return {"ok": True, **status_payload}

    @app.get("/api/v1/tasks")
    async def list_tasks(thread_id: str | None = None) -> dict[str, Any]:
        return {"ok": True, "tasks": container.orchestrator.list_tasks(thread_id=thread_id)}

    @app.get("/api/v1/tasks/{task_id}")
    async def get_task(task_id: str) -> dict[str, Any]:
        status = container.orchestrator.get_task_status(task_id)
        if status is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        return {"ok": True, **status}

    @app.post("/api/v1/tasks/{task_id}/cancel")
    async def cancel_task(task_id: str, request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)
        status = container.orchestrator.cancel_task(task_id)
        if status is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        return {"ok": True, **status}

    @app.get("/api/v1/tasks/{task_id}/events")
    async def stream_task_events(task_id: str) -> StreamingResponse:
        if container.orchestrator.get_task_status(task_id) is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")

        async def _sse_generator():
            async for evt in container.orchestrator.subscribe_events_stream(
                task_id,
                keepalive_seconds=15.0,
            ):
                if evt is None:
                    yield ": keepalive\n\n"
                    continue
                data_json = json.dumps(evt.model_dump(mode="json"), ensure_ascii=False)
                yield f"event: {evt.kind}\ndata: {data_json}\n\n"

        return StreamingResponse(
            _sse_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/v1/tasks/{task_id}/trace")
    async def get_task_trace(task_id: str) -> dict[str, Any]:
        trace = container.memory.get_trace(task_id)
        if trace is None:
            raise HTTPException(status_code=404, detail=f"Trace for task '{task_id}' not found.")
        return {"ok": True, "trace": trace}

    # ------------------------------------------------------------------
    # Previews -> Apply / Save Library / Save Template / Download
    # ------------------------------------------------------------------

    @app.get("/api/v1/previews")
    async def list_previews(
        thread_id: str | None = None,
        limit: int = Query(default=50, ge=1, le=200),
    ) -> dict[str, Any]:
        previews = container.preview_staging.list_previews(thread_id=thread_id, limit=limit)
        return {
            "ok": True,
            "previews": [p.model_dump(mode="json") for p in previews],
        }

    @app.get("/api/v1/previews/{preview_id}")
    async def get_preview(preview_id: str) -> dict[str, Any]:
        preview = container.preview_staging.get_preview(preview_id)
        if preview is None:
            raise HTTPException(status_code=404, detail=f"Preview '{preview_id}' not found.")
        return {"ok": True, "preview": preview.model_dump(mode="json")}

    @app.post("/api/v1/previews/{preview_id}/apply")
    async def apply_preview(
        preview_id: str,
        body: PreviewApplyRequest,
        request: Request,
    ) -> dict[str, Any]:
        actor = _extract_actor(
            request,
            bridge_token=container.bridge_token,
            project_id=body.project_id,
            scene_id=body.scene_id,
        )
        try:
            return await container.preview_staging.apply_to_scene(
                preview_id,
                actor,
                mode=body.mode,
                project_id=body.project_id,
                scene_id=body.scene_id,
                comment=body.comment,
            )
        except PreviewNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except PreviewPolicyError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from None

    @app.post("/api/v1/previews/{preview_id}/save-library")
    async def save_preview_to_library(
        preview_id: str,
        body: SaveLibraryRequest,
        request: Request,
    ) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        try:
            return await container.preview_staging.save_to_design_library(
                preview_id,
                actor,
                component_name=body.component_name,
                category=body.category,
            )
        except PreviewNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except PreviewPolicyError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from None

    @app.post("/api/v1/previews/{preview_id}/save-template")
    async def save_preview_to_template(
        preview_id: str,
        body: SaveTemplateRequest,
        request: Request,
    ) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        try:
            return await container.preview_staging.save_to_template_library(
                preview_id,
                actor,
                template_name=body.template_name,
                category=body.category,
            )
        except PreviewNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except PreviewPolicyError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from None

    @app.get("/api/v1/previews/{preview_id}/download/{fmt}")
    async def download_preview(preview_id: str, fmt: str) -> Response:
        try:
            content, mime, filename = container.preview_staging.export_preview(preview_id, fmt)
        except PreviewNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except PreviewExportError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

        safe_filename = sanitize_export_filename(filename, default=f"preview.{fmt.strip().lower()}")
        headers = {
            "Content-Disposition": f'attachment; filename="{safe_filename}"',
            "X-Content-Type-Options": "nosniff",
        }
        if fmt.strip().lower().lstrip(".") == "svg" or mime == "image/svg+xml":
            headers["Content-Security-Policy"] = "sandbox"

        return Response(content=content, media_type=mime, headers=headers)

    # ------------------------------------------------------------------
    # Model Router Config, RAM-Only Secrets & Health (Admin RBAC)
    # ------------------------------------------------------------------

    @app.get("/api/v1/models")
    async def get_models_config() -> dict[str, Any]:
        return {"ok": True, **container.model_router.get_public_config()}

    @app.post("/api/v1/models/config")
    async def update_models_config(body: ModelConfigUpdateRequest, request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        _require_control_plane_access(actor)

        try:
            if body.default_profile:
                container.model_router.set_default_profile(body.default_profile)
            if body.provider_id and body.patch is not None:
                container.model_router.update_provider_config(body.provider_id, body.patch)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

        return {"ok": True, **container.model_router.get_public_config()}

    @app.post("/api/v1/models/secrets")
    async def set_model_secret(body: ModelSecretRequest, request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        _require_control_plane_access(actor)

        try:
            container.model_router.set_runtime_secret(body.provider_id, body.api_key)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None

        pub = container.model_router.get_public_config()["providers"][body.provider_id]
        return {
            "ok": True,
            "provider_id": body.provider_id,
            "secret_configured": pub["secret_configured"],
            "secret_source": pub["secret_source"],
            "storage": "ram_only",
        }

    @app.get("/api/v1/models/health")
    async def models_health() -> dict[str, Any]:
        return {"ok": True, **(await container.model_router.probe_health())}

    # ------------------------------------------------------------------
    # Skills, Rules, Routes, Tools, Protocols & Channels Introspection
    # ------------------------------------------------------------------

    @app.get("/api/v1/skills")
    async def list_skills() -> dict[str, Any]:
        return {"ok": True, "skills": container.skill_registry.list_skills()}

    @app.post("/api/v1/skills/reload")
    async def reload_skills(request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        _require_control_plane_access(actor)
        return {"ok": True, "skills": container.skill_registry.reload()}

    @app.get("/api/v1/rules")
    async def list_rules() -> dict[str, Any]:
        return {"ok": True, "rules": container.rules_loader.list_rules()}

    @app.post("/api/v1/rules/reload")
    async def reload_rules(request: Request) -> dict[str, Any]:
        actor = _extract_actor(request, bridge_token=container.bridge_token)
        _require_control_plane_access(actor)
        return {"ok": True, "rules": container.rules_loader.reload()}

    @app.get("/api/v1/routes")
    async def list_routes() -> dict[str, Any]:
        routes = [r.model_dump(mode="json") for r in container.route_loader.list_routes()]
        return {"ok": True, "routes": routes}

    @app.get("/api/v1/tools")
    async def list_tools(tags: str | None = None) -> dict[str, Any]:
        tag_list = [t.strip() for t in tags.split(",") if t.strip()] if tags else None
        specs = container.tool_registry.list_tools(tags=tag_list)
        return {"ok": True, "tools": [s.model_dump(mode="json") for s in specs]}

    @app.get("/api/v1/protocols")
    async def list_protocols() -> dict[str, Any]:
        return {"ok": True, "protocols": container.protocol_registry.list_protocols()}

    @app.get("/api/v1/channels")
    async def list_channels() -> dict[str, Any]:
        return {"ok": True, "channels": container.channel_gateway.list_channels()}

    # ------------------------------------------------------------------
    # Protocol-Agnostic Interop: MCP, A2A, OpenAI-Compatible API
    # ------------------------------------------------------------------

    @app.post("/mcp/rpc")
    async def mcp_jsonrpc(request: Request) -> Response:
        try:
            payload = await request.json()
        except Exception:
            return JSONResponse(
                status_code=200,
                content={"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
            )
        actor = _extract_actor(request, bridge_token=container.bridge_token, channel="mcp")
        result = await container.mcp_adapter.handle_jsonrpc(payload, actor=actor)
        if result is None:
            return Response(status_code=204)
        return JSONResponse(status_code=200, content=result)

    @app.get("/.well-known/agent.json")
    async def a2a_agent_card(request: Request) -> dict[str, Any]:
        base_url = str(request.base_url).rstrip("/")
        return container.a2a_adapter.get_agent_card(base_url=base_url)

    @app.post("/a2a/tasks")
    async def a2a_submit_task(request: Request) -> dict[str, Any]:
        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON payload.") from None

        actor = _extract_actor(request, bridge_token=container.bridge_token, channel="a2a")
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)
        try:
            envelope = container.a2a_adapter.normalize_task_request(payload, default_actor=actor)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

        submitted = container.orchestrator.submit_task(envelope)
        try:
            done = await container.orchestrator.wait_for_task(submitted["task_id"], timeout=task_timeout_s)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=504, detail="A2A task timed out waiting for completion.") from None

        result = done.get("result") or {}
        preview = result.get("preview") or {}
        summary = preview.get("summary") or f"Task {submitted['task_id']} finished ({done.get('status')})."
        artifacts = []
        if done.get("preview_id"):
            artifacts.append(
                {
                    "name": preview.get("title") or "PreviewBundle",
                    "parts": [
                        {
                            "type": "data",
                            "data": {
                                "preview_id": done.get("preview_id"),
                                "score": done.get("score"),
                                "status": done.get("status"),
                            },
                        }
                    ],
                }
            )
        rpc_id = envelope.metadata.get("a2a_rpc_id")
        resolved_envelope = envelope.model_copy(update={"task_id": submitted["task_id"]})
        return container.a2a_adapter.format_task_response(
            resolved_envelope,
            status="completed" if done.get("status") != "failed" else "failed",
            message_text=redact_secrets(summary),
            artifacts=artifacts,
            rpc_id=rpc_id,
        )

    @app.get("/v1/models")
    async def openai_list_models() -> dict[str, Any]:
        return container.openai_adapter.list_models()

    @app.post("/v1/chat/completions")
    async def openai_chat_completions(request: Request) -> dict[str, Any]:
        try:
            payload = await request.json()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid JSON payload.") from None

        actor = _extract_actor(request, bridge_token=container.bridge_token, channel="openai_compat")
        allowed, reason = container.harness.policy_gate.is_role_authorized(actor, RiskLevel.DRAFT)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)
        try:
            envelope = container.openai_adapter.normalize_chat_completion_request(payload, actor=actor)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

        submitted = container.orchestrator.submit_task(envelope)
        try:
            done = await container.orchestrator.wait_for_task(submitted["task_id"], timeout=task_timeout_s)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=504, detail="Chat completion task timed out.") from None

        result = done.get("result") or {}
        preview = result.get("preview") or {}
        content = (
            f"{preview.get('summary', 'Design preview ready.')}\n"
            f"Preview ID: {done.get('preview_id')}\n"
            f"Quality Score: {done.get('score')}/100"
        )
        resolved_envelope = envelope.model_copy(update={"task_id": submitted["task_id"]})
        return container.openai_adapter.format_chat_completion_response(
            resolved_envelope,
            content=content,
            finish_reason="stop",
        )

    return app
