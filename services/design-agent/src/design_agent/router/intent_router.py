"""Intent Router — Scores user prompts & context against declarative routes.yaml.

Returns a typed `RouteDecision` (from `domain.contracts`) selecting specialist
agents, skills, preview requirement, and hill-climbing target quality score.
"""

from __future__ import annotations

import re
from typing import Any

from design_agent.domain.contracts import RouteDecision
from design_agent.domain.policies import redact_secrets

from .route_loader import RouteLoader, RouteSpec


def _match_keyword(text_lower: str, keyword: str) -> bool:
    kw = keyword.strip().lower()
    if not kw:
        return False
    pattern = rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])"
    return bool(re.search(pattern, text_lower))


class IntentRouter:
    """Keyword + context-aware intent router backed by a hot-reloading `RouteLoader`."""

    def __init__(self, route_loader: RouteLoader, *, auto_reload: bool = True) -> None:
        self.route_loader: RouteLoader = route_loader
        self.auto_reload: bool = auto_reload

    def _build_searchable_text(
        self,
        prompt: str,
        context: dict[str, Any] | None = None,
    ) -> tuple[str, str]:
        prompt_lower = (prompt or "").strip().lower()
        context_parts: list[str] = []
        if context:
            for key in (
                "intent_hint",
                "selected_device_model",
                "device_model",
                "asset_kind",
                "view_mode",
                "target_kind",
                "component_kind",
            ):
                val = context.get(key)
                if isinstance(val, str) and val.strip():
                    context_parts.append(val.strip().lower())
            tags = context.get("tags")
            if isinstance(tags, (list, tuple)):
                context_parts.extend(str(t).strip().lower() for t in tags if str(t).strip())
        context_lower = " ".join(context_parts)
        return prompt_lower, context_lower

    def _score_route(
        self,
        route: RouteSpec,
        prompt_lower: str,
        context_lower: str,
    ) -> tuple[float, list[str]]:
        score = 0.0
        matched: list[str] = []
        for kw in route.keywords:
            weight = 2.2 if (" " in kw or "-" in kw or "&" in kw) else 1.4
            in_prompt = _match_keyword(prompt_lower, kw)
            in_context = bool(context_lower) and _match_keyword(context_lower, kw)
            if in_prompt:
                score += weight
                matched.append(kw)
            elif in_context:
                score += weight * 0.75
                matched.append(f"ctx:{kw}")
        return round(score, 3), matched

    def route(
        self,
        prompt: str,
        context: dict[str, Any] | None = None,
    ) -> RouteDecision:
        """Select the best matching route and return a `RouteDecision`."""
        if self.auto_reload:
            self.route_loader.reload_if_changed()

        # 1. Explicit override via context (if valid)
        if context and context.get("route_override"):
            override_id = str(context["route_override"]).strip()
            override_route = self.route_loader.get_route(override_id)
            if override_route is not None:
                return RouteDecision(
                    route_id=override_route.id,
                    agents=list(override_route.agents),
                    skills=list(override_route.skills),
                    require_preview=override_route.require_preview,
                    hill_climb_target_score=override_route.hill_climb_target_score,
                    confidence=1.0,
                    reason=f"Explicit route override '{override_route.id}'.",
                )

        prompt_lower, context_lower = self._build_searchable_text(prompt, context)
        routes = self.route_loader.list_routes()

        scored_routes: list[tuple[float, int, RouteSpec, list[str]]] = []
        for idx, candidate in enumerate(routes):
            if not candidate.keywords:
                continue
            score, matched = self._score_route(candidate, prompt_lower, context_lower)
            if score > 0.0:
                scored_routes.append((score, -idx, candidate, matched))

        if not scored_routes:
            default_route = self.route_loader.get_default_route()
            return RouteDecision(
                route_id=default_route.id,
                agents=list(default_route.agents),
                skills=list(default_route.skills),
                require_preview=default_route.require_preview,
                hill_climb_target_score=default_route.hill_climb_target_score,
                confidence=0.60,
                reason=f"No specialized route keywords matched; routed to fallback '{default_route.id}'.",
            )

        scored_routes.sort(key=lambda item: (item[0], len(item[3]), item[1]), reverse=True)
        best_score, _neg_idx, best_route, best_matched = scored_routes[0]
        runner_up_score = scored_routes[1][0] if len(scored_routes) > 1 else 0.0

        margin = best_score - runner_up_score
        confidence = min(0.99, round(0.68 + min(best_score * 0.04, 0.22) + min(margin * 0.03, 0.09), 2))
        matched_preview = ", ".join(best_matched[:8])
        reason = redact_secrets(
            f"Matched route '{best_route.id}' (score={best_score:.2f}, hits=[{matched_preview}])."
        )

        return RouteDecision(
            route_id=best_route.id,
            agents=list(best_route.agents),
            skills=list(best_route.skills),
            require_preview=best_route.require_preview,
            hill_climb_target_score=best_route.hill_climb_target_score,
            confidence=confidence,
            reason=reason,
        )
