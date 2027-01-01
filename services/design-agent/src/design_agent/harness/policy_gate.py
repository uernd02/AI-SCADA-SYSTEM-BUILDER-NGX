"""Harness Policy Gate — Enforces IEC 62443 RBAC and preview-before-live-apply rules.

Loads declarative overrides from `config/policies.yaml` while preserving pure
domain fail-closed authorization (`domain.policies.is_role_authorized`) as the
non-bypassable baseline.
"""

from __future__ import annotations

import logging
from copy import deepcopy
from pathlib import Path
from typing import Any

import yaml

from design_agent.domain.contracts import ActorContext, RiskLevel
from design_agent.domain.policies import (
    is_role_authorized as domain_is_role_authorized,
    normalize_role,
)

logger = logging.getLogger(__name__)

DEFAULT_POLICIES: dict[str, Any] = {
    "harness": {
        "max_graph_steps": 24,
        "max_tool_calls_per_task": 40,
        "max_hill_climb_iterations": 4,
        "min_hill_climb_improvement": 1.0,
        "default_target_score": 88.0,
        "task_timeout_seconds": 240,
        "max_concurrent_tasks": 8,
    },
    "rbac": {
        "readonly_roles": ["viewer", "readonly", "read-only", "guest"],
        "operator_roles": ["operator"],
        "engineer_roles": ["engineer", "publisher"],
        "admin_roles": ["admin", "administrator"],
        "risk_permissions": {
            "read": [
                "viewer",
                "readonly",
                "read-only",
                "guest",
                "operator",
                "engineer",
                "publisher",
                "admin",
                "administrator",
            ],
            "draft": ["operator", "engineer", "publisher", "admin", "administrator"],
            "mutate": ["engineer", "publisher", "admin", "administrator"],
            "destructive": ["admin", "administrator"],
        },
    },
    "staging": {
        "always_preview_before_live_apply": True,
        "require_revision_backup_on_apply": True,
        "allowed_export_formats": ["svg", "glb", "png", "json", "zip"],
    },
}


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = deepcopy(value)
    return merged


class PolicyGate:
    """Enforces IEC 62443 RBAC, preview-before-live-apply staging, and export formats."""

    def __init__(
        self,
        policies_yaml_path: str | Path | None = None,
        *,
        policies: dict[str, Any] | None = None,
    ) -> None:
        self._policies_path: Path | None = (
            Path(policies_yaml_path) if policies_yaml_path is not None else None
        )
        self._policies: dict[str, Any] = deepcopy(DEFAULT_POLICIES)
        if policies is not None:
            self._policies = _deep_merge(DEFAULT_POLICIES, policies)
        elif self._policies_path is not None:
            self.reload()

    def reload(self) -> dict[str, Any]:
        """Atomically hot-reload policies from `config/policies.yaml`.

        On a malformed or unreadable file, preserves last-known-good policies.
        """
        if self._policies_path is None or not self._policies_path.exists():
            return deepcopy(self._policies)

        try:
            raw = yaml.safe_load(self._policies_path.read_text(encoding="utf-8")) or {}
            if not isinstance(raw, dict):
                raise ValueError(f"Expected mapping in policies YAML: {self._policies_path}")
            merged = _deep_merge(DEFAULT_POLICIES, raw)
        except (OSError, yaml.YAMLError, ValueError, TypeError) as exc:
            logger.warning(
                "Failed to reload policies YAML (%s); keeping last-known-good policies: %s",
                self._policies_path.name,
                exc,
            )
            return deepcopy(self._policies)

        self._policies = merged
        return deepcopy(self._policies)

    @property
    def policies(self) -> dict[str, Any]:
        return deepcopy(self._policies)

    @property
    def harness_config(self) -> dict[str, Any]:
        return deepcopy(self._policies.get("harness", DEFAULT_POLICIES["harness"]))

    @property
    def staging_config(self) -> dict[str, Any]:
        return deepcopy(self._policies.get("staging", DEFAULT_POLICIES["staging"]))

    @property
    def always_preview_before_live_apply(self) -> bool:
        return bool(self._policies.get("staging", {}).get("always_preview_before_live_apply", True))

    @property
    def require_revision_backup_on_apply(self) -> bool:
        return bool(self._policies.get("staging", {}).get("require_revision_backup_on_apply", True))

    @property
    def allowed_export_formats(self) -> frozenset[str]:
        formats = self._policies.get("staging", {}).get(
            "allowed_export_formats",
            DEFAULT_POLICIES["staging"]["allowed_export_formats"],
        )
        return frozenset(str(fmt).strip().lower() for fmt in formats)

    def is_role_authorized(self, actor: ActorContext, risk: RiskLevel) -> tuple[bool, str]:
        """Fail-closed IEC 62443 RBAC check combining domain baseline + policies.yaml."""
        domain_ok, domain_reason = domain_is_role_authorized(actor, risk)
        if not domain_ok:
            return False, domain_reason

        if actor.is_admin:
            return True, "authorized:admin"

        norm_role = normalize_role(actor.role)
        risk_perms = self._policies.get("rbac", {}).get("risk_permissions", {})
        configured_roles = risk_perms.get(risk.value)
        if configured_roles is not None:
            allowed_set = {normalize_role(r) for r in configured_roles}
            if norm_role not in allowed_set:
                return (
                    False,
                    f"PolicyGate RBAC denied: role '{norm_role}' is not permitted "
                    f"for '{risk.value}' action in policies.yaml.",
                )
        return True, domain_reason

    def check_authorization(self, actor: ActorContext, risk: RiskLevel) -> tuple[bool, str]:
        """Alias for `is_role_authorized`."""
        return self.is_role_authorized(actor, risk)

    def check_preview_before_apply(
        self,
        *,
        preview_staged: bool,
        explicit_user_approval: bool = False,
    ) -> tuple[bool, str]:
        """Enforce `staging.always_preview_before_live_apply` rule from policies.yaml."""
        if not self.always_preview_before_live_apply:
            return True, "preview_not_required"
        if not preview_staged:
            return (
                False,
                "Policy violation (always_preview_before_live_apply): output must be "
                "staged in a PreviewBundle before applying to a live scene or library.",
            )
        if not explicit_user_approval:
            return (
                False,
                "Policy violation (always_preview_before_live_apply): explicit user "
                "approval is required before applying a staged PreviewBundle.",
            )
        return True, "preview_gate_passed"

    def check_live_apply(
        self,
        actor: ActorContext,
        *,
        preview_staged: bool,
        explicit_user_approval: bool,
        risk: RiskLevel = RiskLevel.MUTATE,
    ) -> tuple[bool, str]:
        """Combined RBAC + preview-before-live-apply gate for live SCADA mutations."""
        auth_ok, auth_reason = self.is_role_authorized(actor, risk)
        if not auth_ok:
            return False, auth_reason
        return self.check_preview_before_apply(
            preview_staged=preview_staged,
            explicit_user_approval=explicit_user_approval,
        )

    def is_export_format_allowed(self, fmt: str) -> tuple[bool, str]:
        normalized = (fmt or "").strip().lower().lstrip(".")
        if normalized in self.allowed_export_formats:
            return True, f"export_format_allowed:{normalized}"
        return (
            False,
            f"Export format '{normalized}' is not permitted. "
            f"Allowed formats: {sorted(self.allowed_export_formats)}",
        )
