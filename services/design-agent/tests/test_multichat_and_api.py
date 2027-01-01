"""Integration Tests — Non-Blocking Multi-Chat, Preview/Download, RBAC, 6-DOF GLB, MCP/A2A/OpenAI & Security Hardening."""

from __future__ import annotations

import asyncio
import io
import zipfile
from pathlib import Path
from typing import Any

import httpx

from design_agent.adapters.merge_scada_client import MergeScadaBridgeClient
from design_agent.domain.contracts import ActorContext, InboundEnvelope, generate_auto_thread_title
from design_agent.transport.api import create_app

SERVICE_ROOT = Path(__file__).resolve().parents[1]


class _FakeMergeScadaClient(MergeScadaBridgeClient):
    """In-memory mock of MERGE SCADA Node.js Bridge for deterministic API integration tests."""

    def __init__(self) -> None:
        super().__init__(base_url="http://mock-merge-scada")
        self.applied_blueprints: list[dict[str, Any]] = []
        self.saved_components: list[dict[str, Any]] = []
        self.saved_templates: list[dict[str, Any]] = []

    async def search_catalog_devices(self, query: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "devices": [{"model": "Siemens SINAMICS V20", "vendor": "Siemens"}]}

    async def get_catalog_registers(self, device_query: str, actor: ActorContext | None = None) -> dict[str, Any]:
        return {
            "ok": True,
            "profile": {"modelName": "Siemens SINAMICS V20"},
            "registers": [
                {"name": "STW1_CMD", "address": "40100", "access": "RW"},
                {"name": "HSW_FREQ_SP", "address": "40101", "access": "RW"},
            ],
        }

    async def get_project_comm_tags(self, project_id: str, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "project_id": project_id, "mappings": []}

    async def get_faceplate_contracts(self, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "profiles": ["vfd", "pump", "valve", "motor", "generic"]}

    async def get_scene(self, project_id: str | None = None, scene_id: str | None = None, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "nodes": [], "edges": []}

    async def search_components(self, query: str = "", category: str = "", limit: int = 30, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "components": []}

    async def get_component(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": False, "status": 404, "error": "Not found"}

    async def search_templates(self, query: str = "", category: str = "", limit: int = 25, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": True, "templates": []}

    async def get_template(self, id_or_slug: str, actor: ActorContext | None = None) -> dict[str, Any]:
        return {"ok": False, "status": 404, "error": "Not found"}

    async def apply_blueprint(
        self,
        *,
        project_id: str | None,
        scene_id: str | None,
        blueprint: dict[str, Any],
        mode: str = "merge",
        comment: str = "",
        actor: ActorContext | None = None,
    ) -> dict[str, Any]:
        record = {"project_id": project_id, "scene_id": scene_id, "mode": mode, "comment": comment, "blueprint": blueprint}
        self.applied_blueprints.append(record)
        return {"ok": True, "revision_id": f"rev_{len(self.applied_blueprints)}"}

    async def save_to_design_library(self, payload: dict[str, Any], actor: ActorContext | None = None) -> dict[str, Any]:
        self.saved_components.append(payload)
        return {"ok": True, "component_id": f"cmp_{len(self.saved_components)}"}

    async def save_to_template_library(self, payload: dict[str, Any], actor: ActorContext | None = None) -> dict[str, Any]:
        self.saved_templates.append(payload)
        return {"ok": True, "template_id": f"tpl_{len(self.saved_templates)}"}


async def _wait_task_ready(client: httpx.AsyncClient, task_id: str, headers: dict[str, str] | None = None, timeout: float = 15.0) -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        resp = await client.get(f"/api/v1/tasks/{task_id}", headers=headers or {})
        assert resp.status_code == 200
        data = resp.json()
        if data["status"] in {"preview_ready", "completed", "failed", "cancelled"}:
            return data
        await asyncio.sleep(0.05)
    raise AssertionError(f"Task '{task_id}' did not finish within {timeout}s")


async def test_multichat_concurrent_threads_and_sse_streaming(tmp_path: Path) -> None:
    fake_bridge = _FakeMergeScadaClient()
    app = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path,
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token="",
    )
    eng_headers = {"x-user-role": "engineer", "x-user-actor": "eng_multi"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Health & metadata introspection
        health = await client.get("/health")
        assert health.status_code == 200
        assert health.json()["ok"] is True
        assert set(health.json()["protocols"]) == {"a2a", "mcp", "openai_compat"}

        # Submit 2 independent chat threads concurrently (non-blocking)
        r1, r2 = await asyncio.gather(
            client.post(
                "/api/v1/tasks",
                json={
                    "thread_id": "thr_chat_plant",
                    "prompt": "Design a water treatment SCADA plant with feed tank, Siemens V20 VFD, pump, and control valve",
                    "project_id": "proj_1",
                },
                headers=eng_headers,
            ),
            client.post(
                "/api/v1/tasks",
                json={
                    "thread_id": "thr_chat_robot",
                    "prompt": "Generate a 6-DOF articulated robotic arm workcell with conveyor in 3D GLB",
                    "project_id": "proj_2",
                },
                headers=eng_headers,
            ),
        )
        assert r1.status_code == 200
        assert r2.status_code == 200
        t1 = r1.json()
        t2 = r2.json()
        assert t1["thread_id"] == "thr_chat_plant"
        assert t2["thread_id"] == "thr_chat_robot"
        assert t1["task_id"] != t2["task_id"]

        # Wait for both tasks in parallel
        done1, done2 = await asyncio.gather(
            _wait_task_ready(client, t1["task_id"]),
            _wait_task_ready(client, t2["task_id"]),
        )
        assert done1["status"] == "preview_ready"
        assert done2["status"] == "preview_ready"
        assert done1["preview_id"] != done2["preview_id"]

        # Verify SSE event stream replays full task lifecycle cleanly
        sse_resp = await client.get(f"/api/v1/tasks/{t1['task_id']}/events")
        assert sse_resp.status_code == 200
        assert "text/event-stream" in sse_resp.headers["content-type"]
        assert "event: routed" in sse_resp.text
        assert "event: preview_ready" in sse_resp.text
        assert "event: completed" in sse_resp.text

        # Verify traces & thread message persistence
        trace1 = await client.get(f"/api/v1/tasks/{t1['task_id']}/trace")
        assert trace1.status_code == 200
        assert trace1.json()["trace"]["task_id"] == t1["task_id"]

        threads_resp = await client.get("/api/v1/threads")
        assert threads_resp.status_code == 200
        thread_ids = {t["thread_id"] for t in threads_resp.json()["threads"]}
        assert {"thr_chat_plant", "thr_chat_robot"}.issubset(thread_ids)

        msgs_resp = await client.get("/api/v1/threads/thr_chat_plant/messages")
        assert msgs_resp.status_code == 200
        assert len(msgs_resp.json()["messages"]) >= 2

        # Verify 6-DOF robotic GLB nodes & binary glTF header on thread 2
        robot_preview_resp = await client.get(f"/api/v1/previews/{done2['preview_id']}")
        assert robot_preview_resp.status_code == 200
        robot_preview = robot_preview_resp.json()["preview"]
        glb_assets = [a for a in robot_preview["assets"] if a["kind"] == "glb"]
        assert len(glb_assets) >= 1
        robot_nodes = set(glb_assets[0]["metadata"]["nodes"])
        assert {"JOINT_BASE_YAW", "JOINT_SHOULDER", "JOINT_ELBOW", "JOINT_WRIST_PITCH", "PART_END_EFFECTOR", "PORT_POWER"}.issubset(robot_nodes)

    await app.state.container.orchestrator.shutdown()
    app.state.container.memory.close()


async def test_preview_downloads_and_iec62443_rbac_enforcement(tmp_path: Path) -> None:
    fake_bridge = _FakeMergeScadaClient()
    app = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path,
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token="",
    )
    eng_headers = {"x-user-role": "engineer", "x-user-actor": "lead_eng"}
    admin_headers = {"x-user-role": "admin", "x-user-actor": "sys_admin", "x-user-is-admin": "true"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Generate a plant + 3D + VFD preview so all 5 asset formats (JSON, SVG, GLB, PNG, ZIP) are present
        submit = await client.post(
            "/api/v1/tasks",
            json={
                "prompt": "Build a 3D SCADA plant with feed tank, Siemens V20 VFD, pump, and SVG symbols",
                "project_id": "proj_rbac",
                "scene_id": "scene_main",
            },
            headers=eng_headers,
        )
        assert submit.status_code == 200
        done = await _wait_task_ready(client, submit.json()["task_id"])
        preview_id = done["preview_id"]
        assert preview_id

        # 1. Verify all 5 Download formats: JSON, SVG, GLB, PNG, ZIP + security headers (MEDIUM-1)
        dl_json = await client.get(f"/api/v1/previews/{preview_id}/download/json")
        assert dl_json.status_code == 200
        assert dl_json.headers.get("x-content-type-options") == "nosniff"
        assert dl_json.json()["preview_id"] == preview_id

        dl_svg = await client.get(f"/api/v1/previews/{preview_id}/download/svg")
        assert dl_svg.status_code == 200
        assert dl_svg.headers.get("x-content-type-options") == "nosniff"
        assert dl_svg.headers.get("content-security-policy") == "sandbox"
        assert "<svg" in dl_svg.text.lower()
        assert "<script" not in dl_svg.text.lower()

        dl_glb = await client.get(f"/api/v1/previews/{preview_id}/download/glb")
        assert dl_glb.status_code == 200
        assert dl_glb.content[:4] == b"glTF"

        dl_png = await client.get(f"/api/v1/previews/{preview_id}/download/png")
        assert dl_png.status_code == 200
        assert dl_png.content[:4] == b"\x89PNG"

        dl_zip = await client.get(f"/api/v1/previews/{preview_id}/download/zip")
        assert dl_zip.status_code == 200
        with zipfile.ZipFile(io.BytesIO(dl_zip.content), "r") as zf:
            names = set(zf.namelist())
            assert {"blueprint.json", "template.json", "scorecard.json"}.issubset(names)
            assert any(n.startswith("assets/") and n.endswith(".svg") for n in names)
            assert any(n.startswith("assets/") and n.endswith(".glb") for n in names)
            assert any(n.startswith("assets/") and n.endswith(".png") for n in names)

        # 2. Verify IEC 62443 RBAC 403 for viewer on apply / save-library / save-template
        viewer_headers = {"x-user-role": "viewer", "x-user-actor": "readonly_user"}
        assert (await client.post(f"/api/v1/previews/{preview_id}/apply", json={"mode": "merge"}, headers=viewer_headers)).status_code == 403
        assert (await client.post(f"/api/v1/previews/{preview_id}/save-library", json={"component_name": "Should Fail"}, headers=viewer_headers)).status_code == 403
        assert (await client.post(f"/api/v1/previews/{preview_id}/save-template", json={"template_name": "Should Fail"}, headers=viewer_headers)).status_code == 403

        # 3. Verify Engineer succeeds on Apply, Save Library, and Save Template
        r_apply_ok = await client.post(f"/api/v1/previews/{preview_id}/apply", json={"mode": "merge"}, headers=eng_headers)
        assert r_apply_ok.status_code == 200
        assert r_apply_ok.json()["ok"] is True
        assert r_apply_ok.json()["status"] == "applied"
        assert len(fake_bridge.applied_blueprints) == 1

        r_lib_ok = await client.post(f"/api/v1/previews/{preview_id}/save-library", json={"component_name": "Siemens V20 Skid"}, headers=eng_headers)
        assert r_lib_ok.status_code == 200
        assert r_lib_ok.json()["ok"] is True
        assert len(fake_bridge.saved_components) == 1

        r_tpl_ok = await client.post(f"/api/v1/previews/{preview_id}/save-template", json={"template_name": "Water Plant Template", "category": "water"}, headers=eng_headers)
        assert r_tpl_ok.status_code == 200
        assert r_tpl_ok.json()["ok"] is True
        assert len(fake_bridge.saved_templates) == 1

        # 4. Verify HIGH-6 (admin required on control-plane even in standalone) & RAM-only secrets never leak
        assert (
            await client.post(
                "/api/v1/models/secrets",
                json={"provider_id": "openai", "api_key": "sk-test-super-secret-value-999"},
                headers=eng_headers,
            )
        ).status_code == 403

        sec_resp = await client.post(
            "/api/v1/models/secrets",
            json={"provider_id": "openai", "api_key": "sk-test-super-secret-value-999"},
            headers=admin_headers,
        )
        assert sec_resp.status_code == 200
        assert "sk-test-super-secret-value-999" not in sec_resp.text
        assert sec_resp.json()["storage"] == "ram_only"
        assert sec_resp.json()["secret_configured"] is True

        models_resp = await client.get("/api/v1/models")
        assert models_resp.status_code == 200
        assert "sk-test-super-secret-value-999" not in models_resp.text

    await app.state.container.orchestrator.shutdown()
    app.state.container.memory.close()


async def test_protocol_agnostic_mcp_a2a_and_openai_compat_endpoints(tmp_path: Path) -> None:
    fake_bridge = _FakeMergeScadaClient()
    app = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path,
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token="",
    )

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 1. MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`)
        mcp_init = await client.post(
            "/mcp/rpc",
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        )
        assert mcp_init.status_code == 200
        assert mcp_init.json()["result"]["serverInfo"]["name"] == "merge-design-builder-ai"

        mcp_list = await client.post(
            "/mcp/rpc",
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        )
        assert mcp_list.status_code == 200
        tool_names = {t["name"] for t in mcp_list.json()["result"]["tools"]}
        assert {"catalog_get_registers", "generate_svg_asset", "generate_glb_asset", "design_agent_run_task"}.issubset(tool_names)

        mcp_call = await client.post(
            "/mcp/rpc",
            json={
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "generate_svg_asset", "arguments": {"name": "Booster Pump", "isa_role": "pump"}},
            },
            headers={"x-user-role": "engineer"},
        )
        assert mcp_call.status_code == 200
        assert mcp_call.json()["result"]["isError"] is False
        assert mcp_call.json()["result"]["structuredContent"]["asset"]["kind"] == "svg"

        # MEDIUM-4: Direct unpreviewed MCP live apply MUST be rejected by always_preview_before_live_apply
        mcp_unpreviewed_apply = await client.post(
            "/mcp/rpc",
            json={
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "design_apply_blueprint",
                    "arguments": {"blueprint": {"name": "Direct Unpreviewed"}},
                },
            },
            headers={"x-user-role": "engineer"},
        )
        assert mcp_unpreviewed_apply.status_code == 200
        assert mcp_unpreviewed_apply.json()["error"]["code"] == -32003

        # 2. A2A Agent Card (`/.well-known/agent.json`) & Task submission (`/a2a/tasks`)
        card = await client.get("/.well-known/agent.json")
        assert card.status_code == 200
        assert card.json()["name"] == "MERGE Design Builder AI"
        assert len(card.json()["skills"]) >= 4

        a2a_task = await client.post(
            "/a2a/tasks",
            json={
                "jsonrpc": "2.0",
                "id": "a2a-1",
                "method": "tasks/send",
                "params": {
                    "sessionId": "sess_a2a_1",
                    "message": {
                        "role": "user",
                        "parts": [{"type": "text", "text": "Create an ISA-101 SVG symbol for a centrifugal pump"}],
                    },
                },
            },
            headers={"x-user-role": "engineer"},
        )
        assert a2a_task.status_code == 200
        a2a_body = a2a_task.json()
        assert a2a_body["jsonrpc"] == "2.0"
        assert a2a_body["id"] == "a2a-1"
        assert a2a_body["result"]["status"]["state"] == "completed"
        assert len(a2a_body["result"]["artifacts"]) >= 1

        # 3. OpenAI-Compatible API (`/v1/models` & `/v1/chat/completions`)
        v1_models = await client.get("/v1/models")
        assert v1_models.status_code == 200
        assert v1_models.json()["object"] == "list"
        assert any(m["id"] == "design-builder-ai" for m in v1_models.json()["data"])

        v1_chat = await client.post(
            "/v1/chat/completions",
            json={
                "model": "design-builder-ai",
                "messages": [
                    {"role": "user", "content": "Design a 6-DOF robot arm workcell in 3D GLB"},
                ],
            },
            headers={"x-user-role": "engineer"},
        )
        assert v1_chat.status_code == 200
        chat_body = v1_chat.json()
        assert chat_body["object"] == "chat.completion"
        assert "Preview ID:" in chat_body["choices"][0]["message"]["content"]
        assert chat_body["x_design_agent"]["task_id"]

    await app.state.container.orchestrator.shutdown()
    app.state.container.memory.close()


async def test_adversarial_security_boundaries_and_orchestrator_guards(tmp_path: Path) -> None:
    """Verify CRITICAL-1, CRITICAL-2, HIGH-3, HIGH-5, and HIGH-6 hardening invariants."""
    fake_bridge = _FakeMergeScadaClient()

    # Part A: Standalone mode -> omitted headers fail-closed to 'viewer' (403); admin required on control-plane (HIGH-6);
    # legacy `x-user-admin` alias ignored (HIGH-5); CORS never uses wildcard + credentials (CRITICAL-2).
    app_dev = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path / "dev",
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token="",
    )
    cors_mw = [m for m in app_dev.user_middleware if m.cls.__name__ == "CORSMiddleware"]
    assert len(cors_mw) == 1
    assert "*" not in (cors_mw[0].kwargs.get("allow_origins") or [])
    assert cors_mw[0].kwargs.get("allow_credentials") is False

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_dev), base_url="http://test") as client:
        # Omitted role -> viewer -> 403
        assert (await client.post("/api/v1/tasks", json={"prompt": "Build tank"})).status_code == 403
        assert (await client.post("/api/v1/models/config", json={"default_profile": "balanced"})).status_code == 403
        assert (await client.post("/api/v1/models/secrets", json={"provider_id": "openai", "api_key": "sk-1234567890"})).status_code == 403
        assert (await client.post("/api/v1/skills/reload")).status_code == 403
        assert (await client.post("/api/v1/rules/reload")).status_code == 403
        assert (await client.post("/a2a/tasks", json={"prompt": "Build tank"})).status_code == 403
        assert (
            await client.post(
                "/v1/chat/completions",
                json={"model": "design-builder-ai", "messages": [{"role": "user", "content": "Build tank"}]},
            )
        ).status_code == 403

        # HIGH-5: legacy `x-user-admin: true` header alias MUST NOT grant admin privileges
        assert (
            await client.post("/api/v1/skills/reload", headers={"x-user-role": "viewer", "x-user-admin": "true"})
        ).status_code == 403

        # HIGH-6: engineer is denied on control-plane endpoints even in standalone mode; admin succeeds
        eng_headers = {"x-user-role": "engineer", "x-user-actor": "local_eng"}
        admin_headers = {"x-user-role": "admin", "x-user-actor": "local_admin"}
        assert (await client.post("/api/v1/skills/reload", headers=eng_headers)).status_code == 403
        assert (await client.post("/api/v1/rules/reload", headers=eng_headers)).status_code == 403
        assert (await client.post("/api/v1/skills/reload", headers=admin_headers)).status_code == 200
        assert (await client.post("/api/v1/rules/reload", headers=admin_headers)).status_code == 200

        # HIGH-3: Duplicate task_id collision allocates fresh unique task_id & cancel_task preserves terminal status
        orch = app_dev.state.container.orchestrator
        env_a = InboundEnvelope(
            task_id="tsk_dup_collision",
            thread_id="thr_dup_1",
            prompt="Design ISA-101 pump",
            actor=ActorContext(actor="eng", role="engineer"),
        )
        env_b = InboundEnvelope(
            task_id="tsk_dup_collision",
            thread_id="thr_dup_2",
            prompt="Design ISA-101 tank",
            actor=ActorContext(actor="eng", role="engineer"),
        )
        sub_a = orch.submit_task(env_a)
        sub_b = orch.submit_task(env_b)
        assert sub_a["task_id"] == "tsk_dup_collision"
        assert sub_b["task_id"] != "tsk_dup_collision"

        done_a = await orch.wait_for_task(sub_a["task_id"])
        done_b = await orch.wait_for_task(sub_b["task_id"])
        assert done_a["status"] == "preview_ready"
        assert done_b["status"] == "preview_ready"

        # Cancelling an already-terminal task MUST NOT overwrite its status to 'cancelled'
        after_cancel = orch.cancel_task(sub_a["task_id"])
        assert after_cancel is not None
        assert after_cancel["status"] == "preview_ready"

    await app_dev.state.container.orchestrator.shutdown()
    app_dev.state.container.memory.close()

    # Part B: Hardened Proxy Mode (bridge_token configured)
    # CRITICAL-2: Unauthenticated GET/POST/MCP routes return 401; only GET /health returns 200!
    # CRITICAL-1: Even WITH valid bridge_token, JSON body role/is_admin fields CANNOT escalate verified viewer/engineer headers!
    secret_token = "bridge-secret-token-9f8e7d6c"
    app_prod = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path / "prod",
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token=secret_token,
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_prod), base_url="http://test") as client:
        # GET /health remains publicly reachable for liveness probes
        assert (await client.get("/health")).status_code == 200

        spoofed_admin_headers = {
            "x-user-role": "admin",
            "x-user-actor": "attacker",
            "x-user-is-admin": "true",
        }
        wrong_token_headers = {
            **spoofed_admin_headers,
            "x-design-agent-bridge-token": "wrong-token",
        }

        # CRITICAL-2: Unauthenticated GET, POST, and MCP endpoints ALL return 401 Unauthorized!
        for headers in ({}, spoofed_admin_headers, wrong_token_headers):
            assert (await client.get("/api/v1/previews", headers=headers)).status_code == 401
            assert (await client.get("/api/v1/threads", headers=headers)).status_code == 401
            assert (await client.get("/api/v1/models", headers=headers)).status_code == 401
            assert (
                await client.post("/mcp/rpc", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}, headers=headers)
            ).status_code == 401
            assert (
                await client.post("/api/v1/tasks", json={"prompt": "Spoofed"}, headers=headers)
            ).status_code == 401

        # CRITICAL-1: Verified bridge token + viewer header CANNOT escalate via JSON body {"role": "admin", "is_admin": true}
        trusted_viewer = {
            "x-design-agent-bridge-token": secret_token,
            "x-user-role": "viewer",
            "x-user-actor": "readonly_proxy_user",
        }
        assert (
            await client.post(
                "/api/v1/tasks",
                json={"prompt": "Escalate me", "role": "admin", "is_admin": True, "actor": "root"},
                headers=trusted_viewer,
            )
        ).status_code == 403

        # Valid bridge token + engineer role: allowed on tasks, DENIED on admin control-plane even with body escalation attempt
        trusted_eng = {
            "x-design-agent-bridge-token": secret_token,
            "x-user-role": "engineer",
            "x-user-actor": "verified_eng",
        }
        r_task = await client.post("/api/v1/tasks", json={"prompt": "Build ISA-101 pump"}, headers=trusted_eng)
        assert r_task.status_code == 200
        done = await _wait_task_ready(client, r_task.json()["task_id"], headers=trusted_eng)
        assert done["status"] == "preview_ready"

        # Viewer with valid bridge token trying to apply preview with body role="admin" STILL gets 403 (CRITICAL-1)
        assert (
            await client.post(
                f"/api/v1/previews/{done['preview_id']}/apply",
                json={"mode": "merge", "role": "admin", "is_admin": True},
                headers=trusted_viewer,
            )
        ).status_code == 403

        # Engineer denied on admin control-plane
        assert (await client.post("/api/v1/models/config", json={"default_profile": "local_first"}, headers=trusted_eng)).status_code == 403
        assert (await client.post("/api/v1/models/secrets", json={"provider_id": "openai", "api_key": "sk-eng123456"}, headers=trusted_eng)).status_code == 403
        assert (await client.post("/api/v1/skills/reload", headers=trusted_eng)).status_code == 403
        assert (await client.post("/api/v1/rules/reload", headers=trusted_eng)).status_code == 403

        # Valid bridge token + admin role: succeeds on all control-plane endpoints
        trusted_admin = {
            "x-design-agent-bridge-token": secret_token,
            "x-user-role": "admin",
            "x-user-actor": "verified_admin",
            "x-user-is-admin": "true",
        }
        assert (await client.post("/api/v1/models/config", json={"default_profile": "local_first"}, headers=trusted_admin)).status_code == 200
        assert (await client.post("/api/v1/models/secrets", json={"provider_id": "openai", "api_key": "sk-admin123456"}, headers=trusted_admin)).status_code == 200
        assert (await client.post("/api/v1/skills/reload", headers=trusted_admin)).status_code == 200
        assert (await client.post("/api/v1/rules/reload", headers=trusted_admin)).status_code == 200

    await app_prod.state.container.orchestrator.shutdown()
    app_prod.state.container.memory.close()


async def test_thread_conversation_management_autotitle_pin_rename_delete_and_rbac(tmp_path: Path) -> None:
    """Full Antigravity/ChatGPT conversation management: auto-title, preserve rename, pin/unpin, project scope, cancel+delete, RBAC."""
    fake_bridge = _FakeMergeScadaClient()
    app = create_app(
        base_dir=SERVICE_ROOT,
        data_dir=tmp_path,
        mock_llm=True,
        scada_client=fake_bridge,
        bridge_token="",
    )
    viewer_headers = {"x-user-role": "viewer", "x-user-actor": "readonly_user"}
    eng_headers = {"x-user-role": "engineer", "x-user-actor": "eng_conv"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 1. Viewer is denied (403) on POST / PATCH / DELETE thread mutations
        assert (await client.post("/api/v1/threads", json={"project_id": "proj_x"}, headers=viewer_headers)).status_code == 403
        assert (await client.patch("/api/v1/threads/thr_missing", json={"title": "Nope"}, headers=viewer_headers)).status_code == 403
        assert (await client.delete("/api/v1/threads/thr_missing", headers=viewer_headers)).status_code == 403

        # 2. Engineer gets 404 on unknown threads
        assert (await client.patch("/api/v1/threads/thr_does_not_exist", json={"title": "Missing"}, headers=eng_headers)).status_code == 404
        assert (await client.delete("/api/v1/threads/thr_does_not_exist", headers=eng_headers)).status_code == 404

        # 3. Create blank threads across two projects
        c1 = await client.post(
            "/api/v1/threads",
            json={"project_id": "proj_alpha", "scene_id": "scn_1"},
            headers=eng_headers,
        )
        assert c1.status_code == 200
        thr1 = c1.json()["thread"]
        assert thr1["title"] == "New Conversation"
        assert thr1["is_pinned"] is False
        assert thr1["project_id"] == "proj_alpha"
        thr1_id = thr1["thread_id"]

        c2 = await client.post(
            "/api/v1/threads",
            json={"title": "New Chat", "project_id": "proj_alpha"},
            headers=eng_headers,
        )
        assert c2.status_code == 200
        thr2_id = c2.json()["thread"]["thread_id"]

        c3 = await client.post(
            "/api/v1/threads",
            json={"title": "Beta Plant Screen", "project_id": "proj_beta"},
            headers=eng_headers,
        )
        assert c3.status_code == 200
        thr3_id = c3.json()["thread"]["thread_id"]

        # LOW-1 regression: `[redacted].` preserves exact lowercase `[redacted]`
        redacted_punct = generate_auto_thread_title("Design VFD using [redacted]. for pump")
        assert "[redacted]." in redacted_punct
        assert "[Redacted]" not in redacted_punct

        # 4. Submitting first prompt on blank thread auto-titles immediately and returns `thread_title` (HIGH-5)!
        sub1 = await client.post(
            "/api/v1/tasks",
            json={
                "thread_id": thr1_id,
                "prompt": "Please can you design a Siemens V20 VFD faceplate",
                "project_id": "proj_alpha",
                "scene_id": "scn_1",
            },
            headers=eng_headers,
        )
        assert sub1.status_code == 200
        assert sub1.json()["thread_title"] == "Siemens V20 VFD Faceplate"
        done1 = await _wait_task_ready(client, sub1.json()["task_id"], headers=eng_headers)
        assert done1["status"] == "preview_ready"

        sub2 = await client.post(
            "/api/v1/tasks",
            json={
                "thread_id": thr2_id,
                "prompt": "Build a 6-DOF robotic palletizing cell",
                "project_id": "proj_alpha",
            },
            headers=eng_headers,
        )
        assert sub2.status_code == 200
        assert sub2.json()["thread_title"] == "6-DOF Robotic Palletizing Cell"
        done2 = await _wait_task_ready(client, sub2.json()["task_id"], headers=eng_headers)
        assert done2["status"] == "preview_ready"

        # Verify auto-titles, latest_preview_id, and project-scoped listing
        alpha_list = await client.get("/api/v1/threads", params={"project_id": "proj_alpha"})
        assert alpha_list.status_code == 200
        alpha_threads = {t["thread_id"]: t for t in alpha_list.json()["threads"]}
        assert set(alpha_threads.keys()) == {thr1_id, thr2_id}
        assert alpha_threads[thr1_id]["title"] == "Siemens V20 VFD Faceplate"
        assert alpha_threads[thr1_id]["latest_preview_id"] == done1["preview_id"]
        assert alpha_threads[thr1_id]["message_count"] >= 2
        assert alpha_threads[thr2_id]["title"] == "6-DOF Robotic Palletizing Cell"
        assert alpha_threads[thr2_id]["latest_preview_id"] == done2["preview_id"]

        beta_list = await client.get("/api/v1/threads", params={"project_id": "proj_beta"})
        assert [t["thread_id"] for t in beta_list.json()["threads"]] == [thr3_id]

        # 5. Rename thr1 (with secret redaction) & pin it; verify pin ordering puts thr1 first!
        assert (
            await client.patch(f"/api/v1/threads/{thr1_id}", json={"title": "   "}, headers=eng_headers)
        ).status_code == 400
        assert (
            await client.patch(f"/api/v1/threads/{thr1_id}", json={"title": "X" * 121}, headers=eng_headers)
        ).status_code == 400

        patch1 = await client.patch(
            f"/api/v1/threads/{thr1_id}",
            json={"title": "V20 Drive Bay 1 sk-leakedsecret123456", "is_pinned": True},
            headers=eng_headers,
        )
        assert patch1.status_code == 200
        patched_thr1 = patch1.json()["thread"]
        assert patched_thr1["is_pinned"] is True
        assert "sk-leakedsecret123456" not in patched_thr1["title"]
        assert "[redacted]" in patched_thr1["title"]
        custom_title = patched_thr1["title"]

        # Subsequent prompt on thr1 MUST preserve manual rename & is_pinned and return preserved `thread_title`!
        sub1_followup = await client.post(
            "/api/v1/tasks",
            json={
                "thread_id": thr1_id,
                "prompt": "Add discharge pressure gauge and high alarm",
                "project_id": "proj_alpha",
            },
            headers=eng_headers,
        )
        assert sub1_followup.status_code == 200
        assert sub1_followup.json()["thread_title"] == custom_title
        await _wait_task_ready(client, sub1_followup.json()["task_id"], headers=eng_headers)

        # Touch thr2 so its updated_at is strictly newer than thr1, yet pinned thr1 stays first!
        sub2_followup = await client.post(
            "/api/v1/tasks",
            json={
                "thread_id": thr2_id,
                "prompt": "Add pallet conveyor photo-eye sensor",
                "project_id": "proj_alpha",
            },
            headers=eng_headers,
        )
        assert sub2_followup.status_code == 200
        await _wait_task_ready(client, sub2_followup.json()["task_id"], headers=eng_headers)

        pinned_order = (await client.get("/api/v1/threads", params={"project_id": "proj_alpha"})).json()["threads"]
        assert [t["thread_id"] for t in pinned_order] == [thr1_id, thr2_id]
        assert pinned_order[0]["title"] == custom_title
        assert pinned_order[0]["is_pinned"] is True

        # Unpinning thr1 puts newer thr2 back on top!
        unpin_resp = await client.patch(
            f"/api/v1/threads/{thr1_id}",
            json={"is_pinned": False},
            headers=eng_headers,
        )
        assert unpin_resp.status_code == 200
        assert unpin_resp.json()["thread"]["is_pinned"] is False
        unpinned_order = (await client.get("/api/v1/threads", params={"project_id": "proj_alpha"})).json()["threads"]
        assert [t["thread_id"] for t in unpinned_order] == [thr2_id, thr1_id]

        # 6. Deleting a thread with an active running task cancels the task and cascades messages/previews/traces!
        gate = asyncio.Event()
        orig_run = app.state.container.graph_engine.run

        async def _slow_run(envelope: InboundEnvelope, **kwargs: Any) -> dict[str, Any]:
            if envelope.thread_id == thr1_id:
                await gate.wait()
            return await orig_run(envelope, **kwargs)

        app.state.container.graph_engine.run = _slow_run  # type: ignore[method-assign]
        try:
            active_sub = await client.post(
                "/api/v1/tasks",
                json={"thread_id": thr1_id, "prompt": "Long running task to cancel", "project_id": "proj_alpha"},
                headers=eng_headers,
            )
            assert active_sub.status_code == 200
            active_task_id = active_sub.json()["task_id"]
            await asyncio.sleep(0.05)

            del_resp = await client.delete(f"/api/v1/threads/{thr1_id}", headers=eng_headers)
            assert del_resp.status_code == 200
            del_body = del_resp.json()
            assert del_body["ok"] is True
            assert del_body["deleted"] is True
            assert del_body["cancelled_tasks"] >= 1
            assert del_body["purged_tasks"] >= 3
        finally:
            app.state.container.graph_engine.run = orig_run  # type: ignore[method-assign]
            gate.set()

        # HIGH-2: Verify ALL tasks for thr1 were cancelled and purged from GET /api/v1/tasks (never resurrect!)
        assert (await client.get(f"/api/v1/tasks/{active_task_id}")).status_code == 404
        assert (await client.get(f"/api/v1/tasks/{done1['task_id']}")).status_code == 404
        assert (await client.get("/api/v1/tasks", params={"thread_id": thr1_id})).json()["tasks"] == []
        all_tasks_after = (await client.get("/api/v1/tasks")).json()["tasks"]
        assert all(t["thread_id"] != thr1_id for t in all_tasks_after)
        assert any(t["thread_id"] == thr2_id for t in all_tasks_after)

        assert (await client.get(f"/api/v1/threads/{thr1_id}/messages")).json()["messages"] == []
        assert (await client.get(f"/api/v1/previews/{done1['preview_id']}")).status_code == 404
        assert (await client.get(f"/api/v1/tasks/{done1['task_id']}/trace")).status_code == 404

        remaining = [t["thread_id"] for t in (await client.get("/api/v1/threads", params={"project_id": "proj_alpha"})).json()["threads"]]
        assert remaining == [thr2_id]

    await app.state.container.orchestrator.shutdown()
    app.state.container.memory.close()
