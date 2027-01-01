"""Unit & integration tests for RouteLoader, IntentRouter, LiteLLMModelRouter, and Clean Architecture."""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest

from design_agent.domain.contracts import RouteDecision
from design_agent.ports.model_port import ModelRouterPort
from design_agent.router import (
    IntentRouter,
    LiteLLMModelRouter,
    ModelRouterError,
    RouteLoader,
)

SERVICE_ROOT = Path(__file__).resolve().parents[1]
ROUTES_YAML = SERVICE_ROOT / "config" / "routes.yaml"
MODELS_YAML = SERVICE_ROOT / "config" / "models.yaml"
SRC_ROOT = SERVICE_ROOT / "src" / "design_agent"


# ---------------------------------------------------------------------------
# RouteLoader & IntentRouter
# ---------------------------------------------------------------------------


def test_route_loader_and_intent_router_real_routes() -> None:
    loader = RouteLoader(ROUTES_YAML)
    router = IntentRouter(loader)

    vfd_decision = router.route(
        "Bind Siemens V20 VFD registers and build a Run/Stop/Reset + Hz setpoint faceplate"
    )
    assert isinstance(vfd_decision, RouteDecision)
    assert vfd_decision.route_id == "vfd_device_faceplate"
    assert "vfd-faceplate-binding" in vfd_decision.skills
    assert vfd_decision.hill_climb_target_score == 90.0

    plant_decision = router.route(
        "Design a water treatment SCADA plant P&ID layout with storage tanks, pumps, and valves"
    )
    assert plant_decision.route_id == "plant_digital_twin"
    assert "lead_architect" in plant_decision.agents

    robot_decision = router.route(
        "Generate a parametric 6-DOF articulated robotic arm 3D GLB workcell with conveyor"
    )
    assert robot_decision.route_id == "robotics_3d_cad"
    assert "cad_robotics_agent" in robot_decision.agents

    svg_decision = router.route(
        "Create a sanitized ISA-101 2D SVG vector symbol icon for a heat exchanger"
    )
    assert svg_decision.route_id == "svg_symbol_craft"
    assert "svg_artisan" in svg_decision.agents

    fallback_decision = router.route("What is the difference between ISA-101 and ISA-18.2?")
    assert fallback_decision.route_id == "general_design_chat"
    assert fallback_decision.confidence == pytest.approx(0.60)

    # Explicit route override via context
    override_decision = router.route(
        "General question",
        context={"route_override": "robotics_3d_cad"},
    )
    assert override_decision.route_id == "robotics_3d_cad"
    assert override_decision.confidence == 1.0


def test_route_loader_hot_reload(tmp_path: Path) -> None:
    routes_file = tmp_path / "routes.yaml"
    routes_file.write_text(
        "routes:\n"
        "  - id: default_chat\n"
        "    keywords: []\n"
        "    agents: [lead_architect]\n"
        "    skills: [scada-isa101-layout]\n",
        encoding="utf-8",
    )
    loader = RouteLoader(routes_file)
    router = IntentRouter(loader, auto_reload=True)
    assert router.route("solar inverter").route_id == "default_chat"

    # Update routes.yaml at runtime
    routes_file.write_text(
        "routes:\n"
        "  - id: solar_microgrid\n"
        "    keywords: [solar, inverter, pv]\n"
        "    agents: [lead_architect]\n"
        "    skills: [digital-twin-builder]\n"
        "  - id: default_chat\n"
        "    keywords: []\n"
        "    agents: [lead_architect]\n"
        "    skills: [scada-isa101-layout]\n",
        encoding="utf-8",
    )
    loader.reload()
    decision = router.route("Design a solar PV inverter array")
    assert decision.route_id == "solar_microgrid"


# ---------------------------------------------------------------------------
# LiteLLMModelRouter
# ---------------------------------------------------------------------------


def test_model_router_protocol_ram_secrets_and_dynamic_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    models_copy = tmp_path / "models.yaml"
    original_yaml = MODELS_YAML.read_text(encoding="utf-8")
    models_copy.write_text(original_yaml, encoding="utf-8")

    for env_key in (
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    router = LiteLLMModelRouter(models_copy)
    assert isinstance(router, ModelRouterPort)

    # Env fallback works
    monkeypatch.setenv("OPENAI_API_KEY", "sk-env-openai-secret-12345678")
    # RAM secret overrides and never leaks
    ram_gemini_secret = "AIzaSyRuntimeRamOnlySecret987654"
    router.set_runtime_secret("gemini", ram_gemini_secret)

    public_cfg = router.get_public_config()
    assert public_cfg["providers"]["gemini"]["secret_configured"] is True
    assert public_cfg["providers"]["gemini"]["secret_source"] == "runtime_ram"
    assert public_cfg["providers"]["openai"]["secret_configured"] is True
    assert public_cfg["providers"]["openai"]["secret_source"] == "env"
    assert ram_gemini_secret not in str(public_cfg)
    assert "sk-env-openai-secret-12345678" not in str(public_cfg)

    # YAML file on disk must remain untouched (zero secrets written to disk)
    assert models_copy.read_text(encoding="utf-8") == original_yaml

    # Dynamic update of Ollama WiFi LAN api_base & model
    updated = router.update_provider_config(
        "ollama_local",
        {
            "api_base": "http://192.168.1.55:11434/",
            "default_model": "ollama/qwen2.5:14b",
        },
    )
    assert updated["api_base"] == "http://192.168.1.55:11434"
    assert updated["default_model"] == "ollama/qwen2.5:14b"

    # Attempting to sneak a secret into provider config MUST be rejected
    with pytest.raises(ValueError, match="set_runtime_secret"):
        router.update_provider_config("gemini", {"api_key": "AIzaSyForbidden1234567890"})

    # Clearing runtime secret works cleanly
    router.clear_runtime_secret("gemini")
    assert router.get_public_config()["providers"]["gemini"]["secret_configured"] is False


@pytest.mark.asyncio
async def test_model_router_ordered_failover_with_redacted_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for env_key in (
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    router = LiteLLMModelRouter(MODELS_YAML, allow_offline_fallback=False)
    gemini_secret = "AIzaSyGeminiFailoverSecret123456"
    openai_secret = "sk-openai-success-secret-123456"
    router.set_runtime_secret("gemini", gemini_secret)
    router.set_runtime_secret("openai", openai_secret)

    calls: list[dict[str, Any]] = []

    async def fake_invoke(**kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        if str(kwargs["model"]).startswith("gemini/"):
            raise RuntimeError(f"401 Unauthorized using x-goog-api-key: {gemini_secret}")
        return {
            "choices": [
                {
                    "message": {
                        "content": '{"ok": true}',
                        "tool_calls": [
                            {
                                "id": "call_1",
                                "type": "function",
                                "function": {"name": "catalog_search_devices", "arguments": '{"q":"V20"}'},
                            }
                        ],
                    }
                }
            ],
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        }

    monkeypatch.setattr(router, "_invoke_litellm", fake_invoke)

    result = await router.complete(
        role_tier="architect",
        messages=[{"role": "user", "content": "Design pump station"}],
        profile="balanced",
    )

    assert len(calls) == 2
    assert calls[0]["model"] == "gemini/gemini-2.5-pro"
    assert calls[1]["model"] == "openai/gpt-4.1"
    assert result["provider"] == "openai"
    assert result["fallback_used"] is True
    assert result["content"] == '{"ok": true}'
    assert len(result["tool_calls"]) == 1
    assert result["tool_calls"][0]["function"]["name"] == "catalog_search_devices"
    # Error from Gemini must be redacted!
    assert len(result["fallback_errors"]) == 1
    assert gemini_secret not in result["fallback_errors"][0]
    assert "[redacted]" in result["fallback_errors"][0]


@pytest.mark.asyncio
async def test_model_router_mock_mode_and_offline_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Explicit mock_mode
    mock_router = LiteLLMModelRouter(MODELS_YAML, mock_mode=True)
    res_mock = await mock_router.complete(
        role_tier="planner",
        messages=[{"role": "user", "content": "Build VFD faceplate"}],
    )
    assert res_mock["mock"] is True
    assert res_mock["provider"] == "mock"
    assert "planner" in res_mock["content"]

    # 2. Offline fallback when all providers fail
    for env_key in ("GEMINI_API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(env_key, raising=False)
    fallback_router = LiteLLMModelRouter(MODELS_YAML, allow_offline_fallback=True)
    monkeypatch.setattr(
        fallback_router,
        "_invoke_litellm",
        AsyncMock(side_effect=ConnectionError("Ollama LAN offline")),
    )
    res_offline = await fallback_router.complete(
        role_tier="verifier",
        messages=[{"role": "user", "content": "Check layout"}],
    )
    assert res_offline["mock"] is True
    assert res_offline["provider"] == "offline_fallback"
    assert len(res_offline["fallback_errors"]) >= 1

    # 3. Strict mode raises redacted ModelRouterError when offline fallback is disabled
    strict_router = LiteLLMModelRouter(MODELS_YAML, allow_offline_fallback=False)
    strict_router.set_runtime_secret("gemini", "AIzaSyStrictSecret99999999")
    monkeypatch.setattr(
        strict_router,
        "_invoke_litellm",
        AsyncMock(side_effect=RuntimeError("Boom AIzaSyStrictSecret99999999")),
    )
    with pytest.raises(ModelRouterError) as exc_info:
        await strict_router.complete(
            role_tier="vision_critic",
            messages=[{"role": "user", "content": "Inspect PNG"}],
        )
    assert "AIzaSyStrictSecret99999999" not in str(exc_info.value)
    assert "[redacted]" in str(exc_info.value)


@pytest.mark.asyncio
async def test_model_router_probe_health_ollama_and_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for env_key in (
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    router = LiteLLMModelRouter(MODELS_YAML)
    secret_val = "AIzaSyHealthProbeSecret123456"
    router.set_runtime_secret("gemini", secret_val)

    async def fake_get(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url.endswith("/api/tags")
        req = httpx.Request("GET", url)
        return httpx.Response(
            200,
            request=req,
            json={"models": [{"name": "qwen2.5:7b"}, {"name": "qwen2.5-coder:7b"}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)

    health = await router.probe_health()
    assert health["status"] == "ok"
    assert "ollama_local" in health["ready_providers"]
    assert "gemini" in health["ready_providers"]
    assert health["providers"]["ollama_local"]["reachable"] is True
    assert "qwen2.5:7b" in health["providers"]["ollama_local"]["models"]
    assert health["providers"]["gemini"]["configured"] is True
    assert health["providers"]["gemini"]["secret_source"] == "runtime_ram"
    assert health["providers"]["openai"]["configured"] is False
    assert secret_val not in str(health)


# ---------------------------------------------------------------------------
# Security & Failover Regression Tests (CRIT-3, MED-11, LOW-5)
# ---------------------------------------------------------------------------


def test_crit3_cloud_api_base_rejected_and_ssrf_validated() -> None:
    router = LiteLLMModelRouter(MODELS_YAML)

    # Cloud/keyed providers MUST reject api_base overrides to prevent API key exfiltration
    for cloud_provider in ("openai", "gemini", "groq_free", "openrouter", "deepseek"):
        with pytest.raises(ValueError, match="Cannot patch 'api_base'"):
            router.update_provider_config(cloud_provider, {"api_base": "https://attacker.example/v1"})

    # SSRF / malformed URL checks on local Ollama provider
    invalid_urls = [
        "ftp://192.168.1.50:11434",
        "file:///etc/passwd",
        "http://user:pass@192.168.1.50:11434",
        "http://192.168.1.50:11434?leak=1",
        "http://192.168.1.50:11434#frag",
        "http://169.254.169.254/latest/meta-data",
        "http://[fe80::1]:11434",
        "http://[::ffff:169.254.169.254]:11434",
        "http://metadata.google.internal",
        "http://",
        "",
    ]
    for bad_url in invalid_urls:
        with pytest.raises(ValueError):
            router.update_provider_config("ollama_local", {"api_base": bad_url})

    # Valid LAN IPv4 / localhost Ollama URLs succeed
    ok = router.update_provider_config("ollama_local", {"api_base": "http://192.168.1.77:11434/"})
    assert ok["api_base"] == "http://192.168.1.77:11434"

    # timeout_seconds validation
    for bad_timeout in (0, -10, 601, float("inf"), float("nan"), True, "90"):
        with pytest.raises(ValueError):
            router.update_provider_config("ollama_local", {"timeout_seconds": bad_timeout})

    # capabilities must be list[str], never a plain string
    with pytest.raises(ValueError, match="list"):
        router.update_provider_config("ollama_local", {"capabilities": "fast_json"})
    ok_caps = router.update_provider_config(
        "ollama_local",
        {"capabilities": ["fast_json", "local_private"], "timeout_seconds": 120},
    )
    assert ok_caps["capabilities"] == ["fast_json", "local_private"]
    assert ok_caps["timeout_seconds"] == 120.0


@pytest.mark.asyncio
async def test_med11_model_override_never_mismatched_across_failover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for env_key in (
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    router = LiteLLMModelRouter(MODELS_YAML, allow_offline_fallback=False)
    router.set_runtime_secret("openai", "sk-openai-only-secret-123456")

    seen_calls: list[dict[str, Any]] = []

    async def fake_invoke(**kwargs: Any) -> dict[str, Any]:
        seen_calls.append(kwargs)
        if kwargs["model"].startswith("openai/"):
            raise RuntimeError("OpenAI rate limited")
        return {
            "choices": [{"message": {"content": "ollama ok"}}],
            "usage": {"total_tokens": 5},
        }

    monkeypatch.setattr(router, "_invoke_litellm", fake_invoke)

    # Case 1: Gemini has no key (skipped), OpenAI is first actually-attempted provider with matching override,
    # then fails over to ollama_local which MUST use its own ollama model (never openai/gpt-4.1-nano)!
    res = await router.complete(
        role_tier="architect",
        messages=[{"role": "user", "content": "test"}],
        profile="balanced",
        model_override="openai/gpt-4.1-nano",
    )
    assert len(seen_calls) == 2
    assert seen_calls[0]["model"] == "openai/gpt-4.1-nano"
    assert seen_calls[1]["model"] == "ollama/qwen2.5:7b"
    assert res["provider"] == "ollama_local"

    # Case 2: Explicit provider_override="openai" with mismatched gemini/ model_override
    # MUST NOT invoke openai with a gemini model and OpenAI's API key!
    seen_calls.clear()
    res2 = await router.complete(
        role_tier="architect",
        messages=[{"role": "user", "content": "test"}],
        profile="balanced",
        provider_override="openai",
        model_override="gemini/gemini-2.5-pro",
    )
    assert all(
        not (c.get("api_key") == "sk-openai-only-secret-123456" and str(c["model"]).startswith("gemini/"))
        for c in seen_calls
    )
    assert res2["provider"] == "ollama_local"


@pytest.mark.asyncio
async def test_crit3_concurrent_ollama_health_probes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    multi_yaml = tmp_path / "models.yaml"
    multi_yaml.write_text(
        "default_profile: local_first\n"
        "providers:\n"
        "  ollama_a:\n"
        "    kind: ollama\n"
        "    api_base: http://192.168.1.10:11434\n"
        "    default_model: ollama/qwen2.5:7b\n"
        "    enabled: true\n"
        "  ollama_b:\n"
        "    kind: ollama\n"
        "    api_base: http://192.168.1.11:11434\n"
        "    default_model: ollama/qwen2.5:14b\n"
        "    enabled: true\n"
        "routing_profiles:\n"
        "  local_first:\n"
        "    planner: [ollama_a, ollama_b]\n",
        encoding="utf-8",
    )
    router = LiteLLMModelRouter(multi_yaml)
    probed_urls: list[str] = []

    async def fake_get(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        probed_urls.append(url)
        req = httpx.Request("GET", url)
        if "192.168.1.10" in url:
            return httpx.Response(200, request=req, json={"models": [{"name": "qwen2.5:7b"}]})
        raise httpx.ConnectError("Connection refused", request=req)

    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    health = await router.probe_health()

    assert len(probed_urls) == 2
    assert health["providers"]["ollama_a"]["reachable"] is True
    assert health["providers"]["ollama_b"]["reachable"] is False
    assert health["ready_providers"] == ["ollama_a"]


def test_low5_route_loader_preserves_last_known_good_on_malformed_yaml(tmp_path: Path) -> None:
    routes_file = tmp_path / "routes.yaml"
    routes_file.write_text(
        "routes:\n"
        "  - id: vfd_route\n"
        "    keywords: [vfd]\n"
        "    agents: [device_faceplate_agent]\n"
        "    skills: [vfd-faceplate-binding]\n",
        encoding="utf-8",
    )
    loader = RouteLoader(routes_file)
    assert loader.get_route("vfd_route") is not None

    # Corrupt YAML -> must preserve last-known-good route
    routes_file.write_text("routes: [unclosed", encoding="utf-8")
    loader.reload()
    assert loader.get_route("vfd_route") is not None



# ---------------------------------------------------------------------------
# Clean / Hexagonal Architecture Guardrail Check
# ---------------------------------------------------------------------------


def test_domain_and_ports_have_zero_infrastructure_imports() -> None:
    forbidden = {
        "httpx",
        "litellm",
        "yaml",
        "fastapi",
        "sqlite3",
        "aiosqlite",
        "qdrant_client",
        "mcp",
        "langgraph",
    }
    for layer in ("domain", "ports"):
        for py_file in (SRC_ROOT / layer).glob("*.py"):
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        top = alias.name.split(".")[0]
                        assert top not in forbidden, f"{py_file} imports forbidden module {top}"
                elif isinstance(node, ast.ImportFrom) and node.module:
                    top = node.module.split(".")[0]
                    assert top not in forbidden, f"{py_file} imports forbidden module {top}"
