"""LangGraph State Schema — Fully JSON/checkpoint-serializable state for DesignGraphEngine."""

from __future__ import annotations

from typing import Any, TypedDict


class DesignGraphState(TypedDict, total=False):
    """Typed state carried across LangGraph nodes and persisted in SQLite checkpoints."""

    envelope: dict[str, Any]
    route: dict[str, Any]
    rules_text: str
    skills_text: str
    memory_context: dict[str, Any]
    blueprint: dict[str, Any]
    assets: list[dict[str, Any]]
    writable_tags: list[str]
    scorecard: dict[str, Any] | None
    iteration: int
    review_notes: list[str]
    preview_id: str | None
    status: str
    events: list[dict[str, Any]]
