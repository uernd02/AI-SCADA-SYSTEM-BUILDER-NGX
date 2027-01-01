"""SCADA Bridge Tool Registrations — Registers MERGE SCADA read & mutate tools into UnifiedToolRegistry.

All tools execute exclusively through `MergeScadaBridgeClient` HTTP APIs, preserving strict
process separation (Design Builder AI never opens MERGE SCADA SQLite files directly).
"""

from __future__ import annotations

from typing import Any

from ..adapters.merge_scada_client import MergeScadaBridgeClient
from ..domain.contracts import ActorContext, RiskLevel
from ..ports.tool_port import ToolRegistryPort, ToolSpec
from .registry import ToolAuthorizationError


def register_scada_tools(
    tool_registry: ToolRegistryPort,
    scada_client: MergeScadaBridgeClient,
    *,
    policy_gate: Any | None = None,
) -> list[str]:
    """Register all 12 MERGE SCADA bridge tools (9 READ, 3 MUTATE) into `tool_registry`."""
    registered: list[str] = []

    # ------------------------------------------------------------------
    # READ-ONLY TOOLS (RiskLevel.READ)
    # ------------------------------------------------------------------

    async def _catalog_search_devices(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        query = str(args.get("query") or args.get("q") or "").strip()
        limit = int(args.get("limit", 25))
        return await scada_client.search_catalog_devices(query=query, limit=limit, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="catalog_search_devices",
            description="Search industrial PLC, VFD, inverter, meter, and sensor devices in the MERGE SCADA Device Knowledge Catalog.",
            input_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search keyword (e.g., 'Siemens V20', 'ABB', 'Delta VFD')."},
                    "limit": {"type": "integer", "default": 25, "minimum": 1, "maximum": 100},
                },
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "catalog", "device", "read"],
        ),
        _catalog_search_devices,
    )
    registered.append("catalog_search_devices")

    async def _catalog_get_registers(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        device_query = str(args.get("device") or args.get("device_query") or args.get("model") or "").strip()
        if not device_query:
            return {"ok": False, "error": "Missing required parameter 'device'."}
        return await scada_client.get_catalog_registers(device_query=device_query, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="catalog_get_registers",
            description="Fetch verified Modbus/OPC-UA register maps, scaling, and R/W access for a device model from the Device Knowledge Catalog.",
            input_schema={
                "type": "object",
                "properties": {
                    "device": {"type": "string", "description": "Device model or family (e.g., 'Siemens V20', 'ABB ACS380')."},
                },
                "required": ["device"],
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "catalog", "registers", "faceplate", "read"],
        ),
        _catalog_get_registers,
    )
    registered.append("catalog_get_registers")

    async def _comm_get_project_tags(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        project_id = str(args.get("project_id") or args.get("projectId") or actor.project_id or "").strip()
        if not project_id:
            return {"ok": False, "error": "No project_id supplied or bound in ActorContext.", "tags": [], "devices": []}
        return await scada_client.get_project_comm_tags(project_id=project_id, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="comm_get_project_tags",
            description="List configured comm devices and live tag mappings (with read/write permissions) for a MERGE SCADA project.",
            input_schema={
                "type": "object",
                "properties": {
                    "project_id": {"type": "string", "description": "Target MERGE SCADA project ID."},
                },
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "comm", "tags", "faceplate", "read"],
        ),
        _comm_get_project_tags,
    )
    registered.append("comm_get_project_tags")

    async def _faceplate_get_contracts(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        return await scada_client.get_faceplate_contracts(actor=actor)

    tool_registry.register(
        ToolSpec(
            name="faceplate_get_contracts",
            description="Retrieve canonical Design Studio FACEPLATE_PROFILES contracts (vfd, servo, motor, pump, valve, generic).",
            input_schema={"type": "object", "properties": {}},
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "faceplate", "contracts", "read"],
        ),
        _faceplate_get_contracts,
    )
    registered.append("faceplate_get_contracts")

    async def _design_get_scene(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        project_id = args.get("project_id") or args.get("projectId") or actor.project_id
        scene_id = args.get("scene_id") or args.get("sceneId") or actor.scene_id
        return await scada_client.get_scene(project_id=project_id, scene_id=scene_id, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="design_get_scene",
            description="Read the current 2D/3D Design Studio scene graph (nodes, edges, bindings, layers) for a project/scene.",
            input_schema={
                "type": "object",
                "properties": {
                    "project_id": {"type": "string"},
                    "scene_id": {"type": "string"},
                },
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "scene", "design", "read"],
        ),
        _design_get_scene,
    )
    registered.append("design_get_scene")

    async def _component_search(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        query = str(args.get("query") or args.get("q") or "").strip()
        category = str(args.get("category") or "").strip()
        try:
            raw_limit = int(args.get("limit", 250))
        except (TypeError, ValueError):
            raw_limit = 250
        limit = max(1, min(500, raw_limit))
        if category:
            return await scada_client.search_components(query=query, category=category, limit=limit, actor=actor)
        return await scada_client.search_components(query=query, limit=limit, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="component_search",
            description="Search existing 2D SVG and 3D GLB industrial equipment components in the MERGE Design Studio Component Library.",
            input_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Component search term (e.g., 'pump', 'vfd', 'tank', 'robot')."},
                    "category": {"type": "string", "description": "Optional component category slug filter."},
                    "limit": {"type": "integer", "default": 250, "minimum": 1, "maximum": 500},
                },
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "component", "library", "read"],
        ),
        _component_search,
    )
    registered.append("component_search")

    async def _component_get(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        id_or_slug = str(
            args.get("id_or_slug") or args.get("id") or args.get("slug") or args.get("component_id") or ""
        ).strip()
        if not id_or_slug:
            return {"ok": False, "error": "Missing required parameter 'id_or_slug'."}
        return await scada_client.get_component(id_or_slug=id_or_slug, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="component_get",
            description="Retrieve full MERGE Design Library component metadata, ports, 2D SVG, and 3D GLB URLs by component ID or slug (e.g., 'v6-pump-01', 'ca-vfd-siemens-sinamics-v20').",
            input_schema={
                "type": "object",
                "properties": {
                    "id_or_slug": {
                        "type": "string",
                        "description": "Exact component ID or slug (e.g., 'v6-tank-05', 'ca-vfd-siemens-sinamics-v20').",
                    },
                },
                "required": ["id_or_slug"],
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "component", "library", "read"],
        ),
        _component_get,
    )
    registered.append("component_get")

    async def _template_search(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        query = str(args.get("query") or args.get("q") or "").strip()
        category = str(args.get("category") or "").strip()
        limit = int(args.get("limit", 25))
        return await scada_client.search_templates(query=query, category=category, limit=limit, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="template_search",
            description="Search existing MERGE Design Library Plant & Workcell Templates (e.g., water treatment, boiler, robotics, solar, textile zones).",
            input_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Template search term (e.g., 'water', 'robotics', 'boiler', 'solar', 'textile')."},
                    "category": {"type": "string", "description": "Optional template category filter."},
                    "limit": {"type": "integer", "default": 25, "minimum": 1, "maximum": 100},
                },
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "template", "library", "read"],
        ),
        _template_search,
    )
    registered.append("template_search")

    async def _template_get(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        id_or_slug = str(
            args.get("id_or_slug") or args.get("id") or args.get("slug") or args.get("template_id") or ""
        ).strip()
        if not id_or_slug:
            return {"ok": False, "error": "Missing required parameter 'id_or_slug'."}
        return await scada_client.get_template(id_or_slug=id_or_slug, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="template_get",
            description="Fetch a full MERGE Plant Template definition (nodes, edges, layers, bindings) by template ID or slug.",
            input_schema={
                "type": "object",
                "properties": {
                    "id_or_slug": {
                        "type": "string",
                        "description": "Exact template ID or slug (e.g., 'v2-flagship-textile-z01-water-etp').",
                    },
                },
                "required": ["id_or_slug"],
            },
            risk_level=RiskLevel.READ,
            source="scada_bridge",
            tags=["scada", "template", "library", "read"],
        ),
        _template_get,
    )
    registered.append("template_get")

    # ------------------------------------------------------------------
    # MUTATING TOOLS (RiskLevel.MUTATE — Engineer / Admin only)
    # ------------------------------------------------------------------

    async def _design_apply_blueprint(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        if policy_gate is not None and getattr(policy_gate, "always_preview_before_live_apply", False):
            preview_approved = bool(args.get("preview_approved"))
            preview_staged = bool(args.get("preview_id")) or preview_approved
            allowed, reason = policy_gate.check_live_apply(
                actor,
                preview_staged=preview_staged,
                explicit_user_approval=preview_approved,
                risk=RiskLevel.MUTATE,
            )
            if not allowed:
                raise ToolAuthorizationError(reason)

        blueprint = args.get("blueprint")
        if not isinstance(blueprint, dict):
            return {"ok": False, "error": "Missing required dict parameter 'blueprint'."}
        project_id = args.get("project_id") or args.get("projectId") or actor.project_id
        scene_id = args.get("scene_id") or args.get("sceneId") or actor.scene_id
        mode = str(args.get("mode") or "merge")
        comment = str(args.get("comment") or "Applied from Design Builder AI Preview")
        return await scada_client.apply_blueprint(
            project_id=project_id,
            scene_id=scene_id,
            blueprint=blueprint,
            mode=mode,
            comment=comment,
            actor=actor,
        )

    tool_registry.register(
        ToolSpec(
            name="design_apply_blueprint",
            description="Atomically commit a previewed SceneBlueprint into a live MERGE Design Studio scene (Engineer/Admin only; requires preview approval).",
            input_schema={
                "type": "object",
                "properties": {
                    "project_id": {"type": "string"},
                    "scene_id": {"type": "string"},
                    "blueprint": {"type": "object"},
                    "mode": {"type": "string", "enum": ["merge", "replace"], "default": "merge"},
                    "comment": {"type": "string"},
                    "preview_id": {"type": "string"},
                    "preview_approved": {"type": "boolean", "default": False},
                },
                "required": ["blueprint"],
            },
            risk_level=RiskLevel.MUTATE,
            source="scada_bridge",
            tags=["scada", "scene", "mutate"],
        ),
        _design_apply_blueprint,
    )
    registered.append("design_apply_blueprint")

    async def _library_save_component(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        payload = dict(args)
        return await scada_client.save_to_design_library(payload=payload, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="library_save_component",
            description="Save a generated 2D SVG / 3D GLB / PNG component asset into the MERGE Design Studio Component Library.",
            input_schema={
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "slug": {"type": "string"},
                    "category": {"type": "string"},
                    "svg": {"type": "string"},
                    "glb_base64": {"type": "string"},
                    "thumbnail_png_base64": {"type": "string"},
                    "metadata": {"type": "object"},
                },
                "required": ["name"],
            },
            risk_level=RiskLevel.MUTATE,
            source="scada_bridge",
            tags=["scada", "library", "component", "mutate"],
        ),
        _library_save_component,
    )
    registered.append("library_save_component")

    async def _library_save_template(args: dict[str, Any], actor: ActorContext) -> dict[str, Any]:
        payload = dict(args)
        return await scada_client.save_to_template_library(payload=payload, actor=actor)

    tool_registry.register(
        ToolSpec(
            name="library_save_template",
            description="Save a verified SCADA plant/workcell blueprint as a reusable template in the MERGE Template Library.",
            input_schema={
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "category": {"type": "string", "default": "ai-generated"},
                    "description": {"type": "string"},
                    "blueprint": {"type": "object"},
                    "thumbnail_png_base64": {"type": "string"},
                },
                "required": ["name", "blueprint"],
            },
            risk_level=RiskLevel.MUTATE,
            source="scada_bridge",
            tags=["scada", "library", "template", "mutate"],
        ),
        _library_save_template,
    )
    registered.append("library_save_template")

    return registered
