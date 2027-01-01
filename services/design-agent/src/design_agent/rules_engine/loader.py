"""Rules Engine Loader — Hot-reloading YAML-frontmatter Markdown rule registry.

Reads `rules/*.md`, parses YAML frontmatter (`id`, `priority`, `scope`, `enforcement`),
sorts deterministically by `(priority, id)`, deduplicates rule IDs, supports atomic
resilient hot-reload via `reload()`, and renders scoped rule prompts (always
preserving `global` safety rules).
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any, Iterable

import yaml
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

_FRONTMATTER_RE = re.compile(
    r"\A(?:\ufeff)?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)",
    re.DOTALL,
)


class RuleDocument(BaseModel):
    """Parsed declarative rule document loaded from `rules/*.md`."""

    id: str
    priority: int = 100
    scope: str = "global"
    enforcement: str = "mandatory"
    body: str
    source_path: str
    metadata: dict[str, Any] = Field(default_factory=dict)

    def to_summary_dict(self) -> dict[str, Any]:
        """Public summary dictionary (omits raw server filesystem paths)."""
        first_heading = ""
        for line in self.body.splitlines():
            stripped = line.strip()
            if stripped.startswith("#"):
                first_heading = stripped.lstrip("#").strip()
                break
        return {
            "id": self.id,
            "priority": self.priority,
            "scope": self.scope,
            "enforcement": self.enforcement,
            "title": first_heading or self.id,
            "char_length": len(self.body),
        }


def _parse_frontmatter(raw_text: str) -> tuple[dict[str, Any], str]:
    match = _FRONTMATTER_RE.match(raw_text)
    if not match:
        return {}, raw_text.strip()
    fm_raw = match.group(1)
    body = raw_text[match.end() :].strip()
    parsed = yaml.safe_load(fm_raw) or {}
    if not isinstance(parsed, dict):
        parsed = {}
    return parsed, body


class RulesLoader:
    """Loads, sorts, hot-reloads, and renders declarative SCADA rules from `rules/*.md`."""

    def __init__(self, rules_dir: str | Path) -> None:
        self.rules_dir: Path = Path(rules_dir)
        self._rules: list[RuleDocument] = []
        self._by_id: dict[str, RuleDocument] = {}
        self.reload()

    def reload(self) -> list[dict[str, Any]]:
        """Atomically re-read all `*.md` rule files from disk, sorted by `(priority, id)`.

        Resilient to a single malformed file: skips unreadable/invalid YAML frontmatter
        with a warning, deduplicates rule IDs (keeping the highest-priority definition),
        and preserves last-known-good state if directory traversal fails.
        """
        if not self.rules_dir.exists() or not self.rules_dir.is_dir():
            if not self._rules:
                self._rules = []
                self._by_id = {}
            return self.list_rules()

        try:
            md_files = sorted(self.rules_dir.glob("*.md"))
        except OSError as exc:
            logger.warning("Failed to list rules directory; keeping last-known-good rules: %s", exc)
            return self.list_rules()

        parsed_docs: list[RuleDocument] = []
        had_errors = False

        for md_path in md_files:
            try:
                raw_text = md_path.read_text(encoding="utf-8")
                meta, body = _parse_frontmatter(raw_text)
                rule_id = str(meta.get("id") or md_path.stem).strip()
                if not rule_id:
                    rule_id = md_path.stem
                try:
                    priority = int(meta.get("priority", 100))
                except (TypeError, ValueError):
                    priority = 100
                scope = str(meta.get("scope") or "global").strip().lower()
                enforcement = str(meta.get("enforcement") or "mandatory").strip().lower()
                parsed_docs.append(
                    RuleDocument(
                        id=rule_id,
                        priority=priority,
                        scope=scope,
                        enforcement=enforcement,
                        body=body,
                        source_path=str(md_path),
                        metadata=dict(meta),
                    )
                )
            except (OSError, yaml.YAMLError, ValueError, TypeError) as exc:
                had_errors = True
                logger.warning("Skipping malformed rule file '%s': %s", md_path.name, exc)

        # If every single file failed and we already have last-known-good state, preserve it
        if had_errors and not parsed_docs and self._rules:
            logger.warning("All rule files failed to load; preserving last-known-good rule set.")
            return self.list_rules()

        parsed_docs.sort(key=lambda r: (r.priority, r.id, r.source_path))

        # Deduplicate rule IDs deterministically (keep first / highest-priority rule)
        deduped: list[RuleDocument] = []
        by_id: dict[str, RuleDocument] = {}
        for doc in parsed_docs:
            if doc.id in by_id:
                logger.warning("Duplicate rule id '%s' ignored during reload.", doc.id)
                continue
            by_id[doc.id] = doc
            deduped.append(doc)

        # Atomic swap
        self._rules = deduped
        self._by_id = by_id
        return self.list_rules()

    def get_rule(self, rule_id: str) -> RuleDocument | None:
        return self._by_id.get(rule_id)

    def get_rules(self, scopes: Iterable[str] | None = None) -> list[RuleDocument]:
        """Return rules in priority order; if `scopes` is provided, always retain `global`."""
        if scopes is None:
            return list(self._rules)
        allowed_scopes = {str(s).strip().lower() for s in scopes if str(s).strip()}
        allowed_scopes.add("global")
        return [rule for rule in self._rules if rule.scope in allowed_scopes]

    def list_rules(self, scopes: Iterable[str] | None = None) -> list[dict[str, Any]]:
        """Return public metadata dictionaries (no raw filesystem paths) sorted by priority."""
        return [rule.to_summary_dict() for rule in self.get_rules(scopes=scopes)]

    def render_rules_prompt(self, scopes: Iterable[str] | None = None) -> str:
        """Render priority-sorted engineering rules into a structured system prompt block."""
        selected = self.get_rules(scopes=scopes)
        if not selected:
            return ""
        sections: list[str] = ["## Active Engineering & Safety Rules (Priority Ordered)"]
        for rule in selected:
            header = (
                f"### [{rule.priority:02d}] {rule.id} "
                f"(scope={rule.scope}, enforcement={rule.enforcement})"
            )
            sections.append(f"{header}\n{rule.body}")
        return "\n\n".join(sections)
