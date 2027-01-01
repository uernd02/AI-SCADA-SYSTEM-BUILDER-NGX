"""Route Loader — Atomic, fault-tolerant hot-loading of `config/routes.yaml`."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)


class RouteSpec(BaseModel):
    """Single declarative route entry parsed from `config/routes.yaml`."""

    id: str
    description: str = ""
    keywords: list[str] = Field(default_factory=list)
    agents: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    require_preview: bool = True
    hill_climb_target_score: float = 88.0


_FALLBACK_ROUTE = RouteSpec(
    id="general_design_chat",
    description="General SCADA design consultation, inspection, or incremental edit",
    keywords=[],
    agents=["lead_architect", "reviewer_fixer"],
    skills=["scada-isa101-layout"],
    require_preview=True,
    hill_climb_target_score=85.0,
)


class RouteLoader:
    """Loads and atomically hot-reloads declarative intent routes from `config/routes.yaml`."""

    def __init__(self, routes_yaml_path: str | Path) -> None:
        self.routes_yaml_path: Path = Path(routes_yaml_path)
        self._routes: list[RouteSpec] = []
        self._by_id: dict[str, RouteSpec] = {}
        self._last_mtime_ns: int | None = None
        self.reload()

    def reload(self) -> list[RouteSpec]:
        """Atomically reload `config/routes.yaml` from disk.

        Preserves last-known-good routes if the file is malformed or unreadable.
        """
        if not self.routes_yaml_path.exists():
            if not self._routes:
                self._routes = [_FALLBACK_ROUTE.model_copy(deep=True)]
                self._by_id = {r.id: r for r in self._routes}
                self._last_mtime_ns = None
            return self.list_routes()

        try:
            stat = self.routes_yaml_path.stat()
            raw = yaml.safe_load(self.routes_yaml_path.read_text(encoding="utf-8")) or {}
            if not isinstance(raw, dict):
                raise ValueError("routes.yaml root must be a mapping")
            raw_routes = raw.get("routes", [])
            if not isinstance(raw_routes, list):
                raise ValueError("routes.yaml 'routes' field must be a list")

            parsed: list[RouteSpec] = []
            seen_ids: set[str] = set()
            for entry in raw_routes:
                if not isinstance(entry, dict) or not entry.get("id"):
                    continue
                route_id = str(entry["id"]).strip()
                if not route_id or route_id in seen_ids:
                    continue
                try:
                    spec = RouteSpec(
                        id=route_id,
                        description=str(entry.get("description", "")),
                        keywords=[
                            str(k).strip() for k in (entry.get("keywords") or []) if str(k).strip()
                        ],
                        agents=[
                            str(a).strip() for a in (entry.get("agents") or []) if str(a).strip()
                        ],
                        skills=[
                            str(s).strip() for s in (entry.get("skills") or []) if str(s).strip()
                        ],
                        require_preview=bool(entry.get("require_preview", True)),
                        hill_climb_target_score=float(entry.get("hill_climb_target_score", 88.0)),
                    )
                    seen_ids.add(route_id)
                    parsed.append(spec)
                except (ValueError, TypeError) as entry_exc:
                    logger.warning("Skipping malformed route entry '%s': %s", route_id, entry_exc)

            if not parsed:
                if self._routes:
                    logger.warning("No valid routes parsed; preserving last-known-good routes.")
                    return self.list_routes()
                parsed = [_FALLBACK_ROUTE.model_copy(deep=True)]

            # Atomic swap
            self._routes = parsed
            self._by_id = {r.id: r for r in parsed}
            self._last_mtime_ns = stat.st_mtime_ns
        except (OSError, yaml.YAMLError, ValueError, TypeError) as exc:
            logger.warning(
                "Failed to reload routes YAML (%s); preserving last-known-good routes: %s",
                self.routes_yaml_path.name,
                exc,
            )
            if not self._routes:
                self._routes = [_FALLBACK_ROUTE.model_copy(deep=True)]
                self._by_id = {r.id: r for r in self._routes}

        return self.list_routes()

    def reload_if_changed(self) -> bool:
        """Hot-reload automatically if `routes.yaml` changed on disk."""
        if not self.routes_yaml_path.exists():
            return False
        try:
            current_mtime = self.routes_yaml_path.stat().st_mtime_ns
        except OSError:
            return False
        if self._last_mtime_ns is None or current_mtime != self._last_mtime_ns:
            self.reload()
            return True
        return False

    def list_routes(self) -> list[RouteSpec]:
        return [r.model_copy(deep=True) for r in self._routes]

    def list_routes_dict(self) -> list[dict[str, Any]]:
        return [r.model_dump() for r in self._routes]

    def get_route(self, route_id: str) -> RouteSpec | None:
        route = self._by_id.get(route_id)
        return route.model_copy(deep=True) if route is not None else None

    def get_default_route(self) -> RouteSpec:
        """Return the configured fallback route (empty keyword list) or safe default."""
        for route in self._routes:
            if not route.keywords:
                return route.model_copy(deep=True)
        return (self._routes[-1] if self._routes else _FALLBACK_ROUTE).model_copy(deep=True)
