"""LiteLLM Model Router Adapter — Implements `ModelRouterPort` with failover & RAM secrets.

Security Invariants:
  - Raw API keys are stored ONLY in process RAM (`_runtime_secrets`) or read from
    environment variables (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`,
    `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`).
  - Raw secrets are NEVER written to YAML, SQLite, disk, public config, or logs.
  - Every provider error string is passed through `domain.policies.redact_secrets`.
  - Dynamic `api_base` patching is strictly restricted to local/self-hosted Ollama
    providers (zero `api_key_env`) with strict URL & link-local/metadata IP validation
    so cloud API keys can never be exfiltrated to an arbitrary host.
  - All shared mutable configuration and runtime secrets are protected by `threading.RLock`.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import math
import os
import threading
import time
from copy import deepcopy
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import httpx
import yaml

from design_agent.domain.policies import redact_secrets

_ALLOWED_PATCH_FIELDS = frozenset(
    {
        "api_base",
        "default_model",
        "vision_model",
        "reasoning_model",
        "timeout_seconds",
        "enabled",
        "display_name",
        "capabilities",
    }
)

_FORBIDDEN_SECRET_FIELDS = frozenset(
    {
        "api_key",
        "secret",
        "token",
        "password",
        "authorization",
        "bearer",
        "credentials",
    }
)

_BLOCKED_METADATA_HOSTS = frozenset(
    {
        "metadata",
        "metadata.google.internal",
        "metadata.goog",
        "instance-data",
    }
)

_IPV4_LINK_LOCAL = ipaddress.ip_network("169.254.0.0/16")
_IPV6_LINK_LOCAL = ipaddress.ip_network("fe80::/10")

_REASONING_TIERS = frozenset({"planner", "architect"})
_VISION_TIERS = frozenset({"vision_critic"})
_MAX_TIMEOUT_SECONDS = 600.0


class ModelRouterError(RuntimeError):
    """Raised when all candidate providers fail and offline fallback is disabled."""


def _validate_api_base(raw_url: Any) -> str:
    """Validate a local/LAN Ollama `api_base` URL against SSRF & metadata endpoints."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise ValueError("api_base must be a non-empty http(s) URL string.")

    cleaned = raw_url.strip()
    parsed = urlparse(cleaned)

    if parsed.scheme.lower() not in {"http", "https"}:
        raise ValueError(f"api_base scheme must be 'http' or 'https' (got '{parsed.scheme}').")
    if not parsed.hostname:
        raise ValueError("api_base must include a non-empty hostname.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("api_base must not embed credentials (username/password).")
    if parsed.query or parsed.fragment:
        raise ValueError("api_base must not include URL query parameters or fragments.")
    # Validate port range if explicitly specified
    _ = parsed.port

    host_lower = parsed.hostname.strip().lower().rstrip(".")
    if host_lower in _BLOCKED_METADATA_HOSTS:
        raise ValueError(f"api_base hostname '{host_lower}' is blocked (cloud metadata endpoint).")

    try:
        ip = ipaddress.ip_address(host_lower)
    except ValueError:
        ip = None

    if ip is not None:
        # Unwrap IPv4-mapped IPv6 addresses (e.g., ::ffff:169.254.169.254)
        effective_ip = ip.ipv4_mapped if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped else ip
        if (
            effective_ip.is_link_local
            or (isinstance(effective_ip, ipaddress.IPv4Address) and effective_ip in _IPV4_LINK_LOCAL)
            or (isinstance(effective_ip, ipaddress.IPv6Address) and effective_ip in _IPV6_LINK_LOCAL)
        ):
            raise ValueError(
                f"api_base IP '{effective_ip}' is rejected (link-local / cloud metadata range)."
            )

    return cleaned.rstrip("/")


def _validate_timeout_seconds(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("timeout_seconds must be a finite number in (0, 600].")
    val = float(value)
    if not math.isfinite(val) or val <= 0.0 or val > _MAX_TIMEOUT_SECONDS:
        raise ValueError(f"timeout_seconds must be finite and in (0, {_MAX_TIMEOUT_SECONDS}].")
    return val


def _validate_capabilities(value: Any) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) and item.strip() for item in value):
        raise ValueError("capabilities must be a list of non-empty strings (list[str]).")
    return [item.strip() for item in value]


def _normalize_tool_calls(raw_tool_calls: Any) -> list[dict[str, Any]]:
    if not raw_tool_calls:
        return []
    normalized: list[dict[str, Any]] = []
    for tc in raw_tool_calls:
        if isinstance(tc, dict):
            fn = tc.get("function") or {}
            normalized.append(
                {
                    "id": str(tc.get("id", "")),
                    "type": str(tc.get("type", "function")),
                    "function": {
                        "name": str(fn.get("name", "")),
                        "arguments": fn.get("arguments", "{}"),
                    },
                }
            )
            continue
        fn_obj = getattr(tc, "function", None)
        normalized.append(
            {
                "id": str(getattr(tc, "id", "") or ""),
                "type": str(getattr(tc, "type", "function") or "function"),
                "function": {
                    "name": str(getattr(fn_obj, "name", "") or "") if fn_obj else "",
                    "arguments": getattr(fn_obj, "arguments", "{}") if fn_obj else "{}",
                },
            }
        )
    return normalized


def _extract_completion_parts(response: Any) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
    """Normalize either a LiteLLM ModelResponse object or a dict response."""
    if isinstance(response, dict):
        choices = response.get("choices") or []
        msg = choices[0].get("message", {}) if choices else {}
        content = msg.get("content") or ""
        tool_calls = _normalize_tool_calls(msg.get("tool_calls"))
        usage = dict(response.get("usage") or {})
        return str(content), tool_calls, usage

    choices = getattr(response, "choices", None) or []
    message = getattr(choices[0], "message", None) if choices else None
    content = getattr(message, "content", "") if message is not None else ""
    tool_calls = _normalize_tool_calls(getattr(message, "tool_calls", None) if message is not None else None)
    raw_usage = getattr(response, "usage", None)
    if isinstance(raw_usage, dict):
        usage = dict(raw_usage)
    elif raw_usage is not None and hasattr(raw_usage, "model_dump"):
        usage = dict(raw_usage.model_dump())
    elif raw_usage is not None:
        usage = {
            "prompt_tokens": int(getattr(raw_usage, "prompt_tokens", 0) or 0),
            "completion_tokens": int(getattr(raw_usage, "completion_tokens", 0) or 0),
            "total_tokens": int(getattr(raw_usage, "total_tokens", 0) or 0),
        }
    else:
        usage = {}
    return str(content or ""), tool_calls, usage


def _default_offline_payload(role_tier: str, messages: list[dict[str, Any]]) -> str:
    """Deterministic offline response so specialist agents & tests function without live APIs."""
    last_user = ""
    for msg in reversed(messages):
        if msg.get("role") == "user":
            last_user = str(msg.get("content", "")).strip()
            break
    summary = (last_user[:160] + "...") if len(last_user) > 160 else last_user
    payload = {
        "mode": "offline_deterministic",
        "role_tier": role_tier,
        "status": "ok",
        "summary": f"Deterministic offline synthesis for role '{role_tier}'.",
        "prompt_excerpt": redact_secrets(summary),
    }
    return json.dumps(payload)


class LiteLLMModelRouter:
    """LiteLLM-backed implementation of `ModelRouterPort` with failover and RAM secret store."""

    def __init__(
        self,
        models_yaml_path: str | Path,
        *,
        mock_mode: bool = False,
        allow_offline_fallback: bool = True,
        mock_responder: Callable[[str, list[dict[str, Any]]], str | dict[str, Any]] | None = None,
        health_timeout_seconds: float = 5.0,
    ) -> None:
        self.models_yaml_path: Path = Path(models_yaml_path)
        self.mock_mode: bool = bool(mock_mode)
        self.allow_offline_fallback: bool = bool(allow_offline_fallback)
        self._mock_responder = mock_responder
        self._health_timeout_seconds: float = float(health_timeout_seconds)

        # Thread-safe lock protecting config dicts and RAM secrets
        self._lock: threading.RLock = threading.RLock()

        # RAM-only secrets store — NEVER written to YAML, disk, or logs
        self._runtime_secrets: dict[str, str] = {}
        self._default_profile: str = "balanced"
        self._providers: dict[str, dict[str, Any]] = {}
        self._routing_profiles: dict[str, dict[str, list[str]]] = {}

        self.reload()

    def reload(self) -> dict[str, Any]:
        """Atomically reload declarative model config from `config/models.yaml` (preserving RAM secrets)."""
        if not self.models_yaml_path.exists():
            raise FileNotFoundError(f"Model config YAML not found: {self.models_yaml_path}")
        raw = yaml.safe_load(self.models_yaml_path.read_text(encoding="utf-8")) or {}
        if not isinstance(raw, dict):
            raise ValueError(f"Expected YAML mapping in {self.models_yaml_path}")

        default_profile = str(raw.get("default_profile", "balanced"))
        providers_raw = raw.get("providers") or {}
        new_providers = {
            str(pid): deepcopy(cfg)
            for pid, cfg in providers_raw.items()
            if isinstance(cfg, dict)
        }
        profiles_raw = raw.get("routing_profiles") or {}
        new_profiles = {
            str(profile_name): {
                str(tier): [str(p) for p in chain]
                for tier, chain in tier_map.items()
                if isinstance(chain, list)
            }
            for profile_name, tier_map in profiles_raw.items()
            if isinstance(tier_map, dict)
        }

        with self._lock:
            self._default_profile = default_profile
            self._providers = new_providers
            self._routing_profiles = new_profiles
            return self.get_public_config()

    # ------------------------------------------------------------------
    # Runtime-only RAM Secret Store (NEVER persisted to disk/YAML/logs)
    # ------------------------------------------------------------------

    def set_runtime_secret(self, provider_id: str, api_key: str) -> None:
        """Store a provider API key in server process RAM only."""
        pid = str(provider_id).strip()
        with self._lock:
            if pid not in self._providers:
                raise KeyError(f"Unknown provider_id: '{pid}'")
            cleaned = (api_key or "").strip()
            if not cleaned:
                self._runtime_secrets.pop(pid, None)
                return
            self._runtime_secrets[pid] = cleaned

    def clear_runtime_secret(self, provider_id: str) -> None:
        """Remove a provider API key from server process RAM."""
        pid = str(provider_id).strip()
        with self._lock:
            self._runtime_secrets.pop(pid, None)

    def _resolve_api_key_locked(self, provider_id: str, cfg: dict[str, Any]) -> tuple[str | None, str]:
        """Resolve secret from RAM first, then env var fallback (caller holds `_lock`)."""
        if provider_id in self._runtime_secrets:
            return self._runtime_secrets[provider_id], "runtime_ram"

        env_var = cfg.get("api_key_env")
        if env_var:
            env_val = (os.environ.get(str(env_var)) or "").strip()
            if env_val:
                return env_val, "env"
            return None, "none"

        if str(cfg.get("kind", "")).lower() == "ollama":
            return None, "local_no_key"
        return None, "none"

    def _all_known_secret_values(self) -> list[str]:
        with self._lock:
            secrets: list[str] = list(self._runtime_secrets.values())
            for cfg in self._providers.values():
                env_var = cfg.get("api_key_env")
                if env_var:
                    val = (os.environ.get(str(env_var)) or "").strip()
                    if val:
                        secrets.append(val)
            return secrets

    def _redact(self, text: str) -> str:
        return redact_secrets(text, extra_secrets=self._all_known_secret_values())

    # ------------------------------------------------------------------
    # Dynamic Runtime Config Mutation (in-memory only, secret & SSRF guarded)
    # ------------------------------------------------------------------

    def update_provider_config(self, provider_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        """Dynamically patch non-secret provider settings (e.g. Ollama LAN `api_base`, `default_model`).

        Security:
          - Rejects secret fields (`api_key`, `secret`, `token`, etc.).
          - Restricts `api_base` patching strictly to local/self-hosted Ollama providers
            (`kind == "ollama"` and no `api_key_env`) with strict URL & link-local IP validation.
          - Validates `timeout_seconds` in `(0, 600]` and `capabilities` as `list[str]`.
        """
        pid = str(provider_id).strip()
        if not isinstance(patch, dict):
            raise ValueError("patch must be a dictionary")

        for key in patch:
            low = str(key).strip().lower()
            if low in _FORBIDDEN_SECRET_FIELDS or "secret" in low or "api_key" in low:
                raise ValueError(
                    f"Field '{key}' cannot be set in provider config; use set_runtime_secret() instead."
                )
            if key not in _ALLOWED_PATCH_FIELDS:
                raise ValueError(
                    f"Unsupported provider config field '{key}'. "
                    f"Allowed fields: {sorted(_ALLOWED_PATCH_FIELDS)}"
                )

        with self._lock:
            if pid not in self._providers:
                raise KeyError(f"Unknown provider_id: '{pid}'")
            cfg = self._providers[pid]
            is_local_ollama = str(cfg.get("kind", "")).lower() == "ollama" and not cfg.get("api_key_env")

            # Validate entire patch before applying so updates are atomic
            validated_updates: dict[str, Any] = {}
            for key, value in patch.items():
                if key == "api_base":
                    if not is_local_ollama:
                        raise ValueError(
                            f"Cannot patch 'api_base' on cloud/keyed provider '{pid}'; "
                            "dynamic api_base is strictly restricted to local Ollama providers."
                        )
                    validated_updates[key] = _validate_api_base(value)
                elif key == "timeout_seconds":
                    validated_updates[key] = _validate_timeout_seconds(value)
                elif key == "enabled":
                    if not isinstance(value, bool):
                        raise ValueError("enabled must be a boolean.")
                    validated_updates[key] = value
                elif key == "capabilities":
                    validated_updates[key] = _validate_capabilities(value)
                else:
                    if value is not None and not isinstance(value, str):
                        raise ValueError(f"Field '{key}' must be a string.")
                    validated_updates[key] = value.strip() if isinstance(value, str) else value

            cfg.update(validated_updates)
            return self.get_public_config()["providers"][pid]

    def set_default_profile(self, profile: str) -> str:
        """Switch active default routing profile at runtime."""
        prof = str(profile).strip()
        with self._lock:
            if prof not in self._routing_profiles:
                raise KeyError(
                    f"Unknown routing profile '{prof}'. Available: {sorted(self._routing_profiles)}"
                )
            self._default_profile = prof
            return self._default_profile

    def get_public_config(self) -> dict[str, Any]:
        """Return safe non-secret model router settings & configured status flags."""
        with self._lock:
            providers_public: dict[str, Any] = {}
            for pid, cfg in self._providers.items():
                key, source = self._resolve_api_key_locked(pid, cfg)
                requires_key = bool(cfg.get("api_key_env"))
                providers_public[pid] = {
                    "provider_id": pid,
                    "kind": cfg.get("kind"),
                    "display_name": cfg.get("display_name", pid),
                    "api_base": cfg.get("api_base"),
                    "api_key_env": cfg.get("api_key_env"),
                    "default_model": cfg.get("default_model"),
                    "vision_model": cfg.get("vision_model"),
                    "reasoning_model": cfg.get("reasoning_model"),
                    "timeout_seconds": cfg.get("timeout_seconds", 90),
                    "enabled": bool(cfg.get("enabled", True)),
                    "capabilities": list(cfg.get("capabilities", [])),
                    "secret_configured": bool(key) if requires_key else True,
                    "secret_source": source,
                }

            return {
                "default_profile": self._default_profile,
                "mock_mode": self.mock_mode,
                "allow_offline_fallback": self.allow_offline_fallback,
                "routing_profiles": deepcopy(self._routing_profiles),
                "providers": providers_public,
            }

    # ------------------------------------------------------------------
    # Completion + Automatic Ordered Failover
    # ------------------------------------------------------------------

    def _snapshot_for_completion(
        self,
        *,
        role_tier: str,
        profile: str | None = None,
        provider_override: str | None = None,
    ) -> tuple[list[str], dict[str, dict[str, Any]], dict[str, str | None], set[str]]:
        """Capture a thread-safe snapshot of chain, provider configs, keys, and known kinds."""
        with self._lock:
            active_profile = profile or self._default_profile
            profile_map = self._routing_profiles.get(active_profile) or self._routing_profiles.get(
                self._default_profile, {}
            )
            base_chain = list(
                profile_map.get(role_tier)
                or profile_map.get("planner")
                or list(self._providers.keys())
            )
            if provider_override:
                override = str(provider_override).strip()
                chain = [override] + [p for p in base_chain if p != override]
            else:
                chain = base_chain

            providers_snapshot = deepcopy(self._providers)
            keys_snapshot = {
                pid: self._resolve_api_key_locked(pid, cfg)[0]
                for pid, cfg in providers_snapshot.items()
            }
            known_kinds = {
                str(cfg.get("kind", "")).strip().lower()
                for cfg in providers_snapshot.values()
                if cfg.get("kind")
            }
            return chain, providers_snapshot, keys_snapshot, known_kinds

    def _select_model(
        self,
        provider_cfg: dict[str, Any],
        *,
        role_tier: str,
        model_override: str | None,
        is_explicit_provider: bool,
        is_first_attempted: bool,
        known_kinds: set[str],
    ) -> tuple[str | None, str | None]:
        """Select model for a candidate provider without ever mismatching model prefix and API key.

        Returns `(model_name, mismatch_error)`.
        """
        provider_kind = str(provider_cfg.get("kind", "")).strip().lower()

        if model_override:
            override_clean = str(model_override).strip()
            override_prefix = (
                override_clean.split("/", 1)[0].strip().lower()
                if "/" in override_clean
                else None
            )
            prefix_is_known_kind = override_prefix is not None and override_prefix in known_kinds

            if prefix_is_known_kind:
                if override_prefix == provider_kind:
                    return override_clean, None
                if is_explicit_provider:
                    return (
                        None,
                        f"model_override '{override_clean}' (prefix '{override_prefix}') "
                        f"does not match provider kind '{provider_kind}'",
                    )
                # On failover to a different provider kind, do NOT apply the mismatched override
            else:
                # Unprefixed model_override: apply only to explicit provider or first actually-attempted candidate
                if is_explicit_provider or is_first_attempted:
                    return override_clean, None

        if role_tier in _VISION_TIERS and provider_cfg.get("vision_model"):
            return str(provider_cfg["vision_model"]), None
        if role_tier in _REASONING_TIERS and provider_cfg.get("reasoning_model"):
            return str(provider_cfg["reasoning_model"]), None
        return str(provider_cfg.get("default_model") or "") or None, None

    async def _invoke_litellm(self, **kwargs: Any) -> Any:
        """Lazily import litellm (offline-safe cost map) and call `litellm.acompletion`."""
        os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
        import litellm

        return await litellm.acompletion(**kwargs)

    def build_offline_response(
        self,
        *,
        role_tier: str,
        messages: list[dict[str, Any]],
        fallback_errors: list[str] | None = None,
    ) -> dict[str, Any]:
        """Return a deterministic mock / offline completion payload."""
        if self._mock_responder is not None:
            custom = self._mock_responder(role_tier, messages)
            if isinstance(custom, dict):
                return {
                    "content": str(custom.get("content", "")),
                    "tool_calls": list(custom.get("tool_calls", [])),
                    "provider": str(
                        custom.get("provider", "mock" if self.mock_mode else "offline_fallback")
                    ),
                    "model": str(
                        custom.get(
                            "model",
                            "deterministic-mock-v1" if self.mock_mode else "deterministic-offline-v1",
                        )
                    ),
                    "usage": dict(
                        custom.get(
                            "usage",
                            {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
                        )
                    ),
                    "mock": True,
                    "fallback_errors": list(fallback_errors or []),
                }
            content = str(custom)
        else:
            content = _default_offline_payload(role_tier, messages)

        return {
            "content": content,
            "tool_calls": [],
            "provider": "mock" if self.mock_mode else "offline_fallback",
            "model": "deterministic-mock-v1" if self.mock_mode else "deterministic-offline-v1",
            "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
            "mock": True,
            "fallback_errors": list(fallback_errors or []),
        }

    async def complete(
        self,
        *,
        role_tier: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        response_format: dict[str, Any] | None = None,
        profile: str | None = None,
        provider_override: str | None = None,
        model_override: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
    ) -> dict[str, Any]:
        """Execute completion with automatic ordered failover across configured providers."""
        if self.mock_mode:
            return self.build_offline_response(role_tier=role_tier, messages=messages)

        chain, providers_snapshot, keys_snapshot, known_kinds = self._snapshot_for_completion(
            role_tier=role_tier,
            profile=profile,
            provider_override=provider_override,
        )
        errors: list[str] = []
        attempted_count = 0

        for idx, provider_id in enumerate(chain):
            cfg = providers_snapshot.get(provider_id)
            if cfg is None:
                errors.append(f"{provider_id}: unknown provider")
                continue

            explicitly_requested = provider_override is not None and provider_id == provider_override
            if not cfg.get("enabled", True) and not explicitly_requested:
                errors.append(f"{provider_id}: skipped (disabled)")
                continue

            api_key = keys_snapshot.get(provider_id)
            if cfg.get("api_key_env") and not api_key:
                errors.append(f"{provider_id}: skipped (no API key configured)")
                continue

            model_name, model_err = self._select_model(
                cfg,
                role_tier=role_tier,
                model_override=model_override,
                is_explicit_provider=explicitly_requested,
                is_first_attempted=(attempted_count == 0),
                known_kinds=known_kinds,
            )
            if model_err is not None:
                errors.append(f"{provider_id}: skipped ({model_err})")
                continue
            if not model_name:
                errors.append(f"{provider_id}: skipped (no model configured)")
                continue

            attempted_count += 1
            kwargs: dict[str, Any] = {
                "model": model_name,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "timeout": float(cfg.get("timeout_seconds", 90)),
            }
            if cfg.get("api_base"):
                kwargs["api_base"] = str(cfg["api_base"])
            if api_key:
                kwargs["api_key"] = api_key
            if tools:
                kwargs["tools"] = tools
            if response_format:
                kwargs["response_format"] = response_format

            try:
                raw_response = await self._invoke_litellm(**kwargs)
                content, tool_calls, usage = _extract_completion_parts(raw_response)
                return {
                    "content": content,
                    "tool_calls": tool_calls,
                    "provider": provider_id,
                    "model": model_name,
                    "usage": usage,
                    "mock": False,
                    "fallback_used": idx > 0,
                    "fallback_errors": errors,
                }
            except Exception as exc:  # noqa: BLE001 - intentional failover across heterogeneous providers
                safe_err = self._redact(f"{type(exc).__name__}: {exc}")
                errors.append(f"{provider_id} ({model_name}): {safe_err}")

        if self.allow_offline_fallback:
            return self.build_offline_response(
                role_tier=role_tier,
                messages=messages,
                fallback_errors=errors,
            )

        summary = self._redact("; ".join(errors) or "No providers available")
        raise ModelRouterError(f"All model providers failed for role '{role_tier}': {summary}")

    # ------------------------------------------------------------------
    # Health Probe (Concurrent Ollama /api/tags + Cloud Key Readiness)
    # ------------------------------------------------------------------

    async def _probe_single_ollama(
        self,
        client: httpx.AsyncClient,
        pid: str,
        api_base: str,
    ) -> tuple[str, dict[str, Any], bool]:
        tags_url = f"{api_base}/api/tags"
        started = time.monotonic()
        try:
            resp = await client.get(tags_url)
            latency_ms = round((time.monotonic() - started) * 1000.0, 2)
            resp.raise_for_status()
            body = resp.json()
            models = [
                str(m.get("name"))
                for m in (body.get("models") or [])
                if isinstance(m, dict) and m.get("name")
            ]
            return (
                pid,
                {
                    "provider_id": pid,
                    "kind": "ollama",
                    "enabled": True,
                    "reachable": True,
                    "status": "healthy",
                    "api_base": api_base,
                    "latency_ms": latency_ms,
                    "models": models,
                },
                True,
            )
        except Exception as exc:  # noqa: BLE001
            latency_ms = round((time.monotonic() - started) * 1000.0, 2)
            return (
                pid,
                {
                    "provider_id": pid,
                    "kind": "ollama",
                    "enabled": True,
                    "reachable": False,
                    "status": "unreachable",
                    "api_base": api_base,
                    "latency_ms": latency_ms,
                    "models": [],
                    "error": self._redact(f"{type(exc).__name__}: {exc}"),
                },
                False,
            )

    async def probe_health(self) -> dict[str, Any]:
        """Concurrently probe LAN Ollama `/api/tags` via httpx and report cloud key readiness."""
        with self._lock:
            default_profile = self._default_profile
            providers_snapshot = deepcopy(self._providers)
            key_info = {
                pid: self._resolve_api_key_locked(pid, cfg)
                for pid, cfg in providers_snapshot.items()
            }

        results: dict[str, Any] = {}
        ready_providers: list[str] = []
        ollama_targets: list[tuple[str, str]] = []

        for pid, cfg in providers_snapshot.items():
            kind = str(cfg.get("kind", "")).lower()
            enabled = bool(cfg.get("enabled", True))

            if kind == "ollama":
                api_base = str(cfg.get("api_base") or "http://127.0.0.1:11434").rstrip("/")
                if not enabled:
                    results[pid] = {
                        "provider_id": pid,
                        "kind": kind,
                        "enabled": False,
                        "reachable": False,
                        "status": "disabled",
                        "api_base": api_base,
                        "models": [],
                    }
                else:
                    ollama_targets.append((pid, api_base))
            else:
                api_key, source = key_info[pid]
                configured = bool(api_key)
                if not enabled:
                    status = "disabled"
                elif configured:
                    status = "ready"
                    ready_providers.append(pid)
                else:
                    status = "unconfigured"

                results[pid] = {
                    "provider_id": pid,
                    "kind": kind,
                    "enabled": enabled,
                    "configured": configured,
                    "secret_source": source,
                    "api_key_env": cfg.get("api_key_env"),
                    "default_model": cfg.get("default_model"),
                    "status": status,
                }

        if ollama_targets:
            async with httpx.AsyncClient(timeout=self._health_timeout_seconds) as client:
                probe_outcomes = await asyncio.gather(
                    *(self._probe_single_ollama(client, pid, base) for pid, base in ollama_targets)
                )
            for pid, entry, is_ready in probe_outcomes:
                results[pid] = entry
                if is_ready:
                    ready_providers.append(pid)

        # Preserve deterministic ordering matching providers_snapshot
        ordered_results = {pid: results[pid] for pid in providers_snapshot if pid in results}
        ready_ordered = [pid for pid in providers_snapshot if pid in ready_providers]

        overall_status = "mock" if self.mock_mode else ("ok" if ready_ordered else "degraded")
        return {
            "status": overall_status,
            "mock_mode": self.mock_mode,
            "default_profile": default_profile,
            "ready_providers": ready_ordered,
            "providers": ordered_results,
        }
