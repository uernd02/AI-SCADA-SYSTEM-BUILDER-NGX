"""Skills Loader & Registry — Progressive-disclosure manifest + SKILL.md registry.

Supports:
  - Atomic, fault-tolerant hot-reload (`reload()`) from `skills/*/manifest.json` + `SKILL.md`
  - Progressive disclosure (`list_skills()` returns lightweight metadata only, no raw paths)
  - Full on-demand instruction retrieval (`get_skill(skill_id)`)
  - Prompt + route-aware matching (`match_skills(prompt, route_skills=None)`)
  - Structured prompt rendering (`render_skills_prompt(skill_ids)`)
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

logger = logging.getLogger(__name__)

_FRONTMATTER_RE = re.compile(
    r"\A(?:\ufeff)?---[ \t]*\r?\n.*?\r?\n---[ \t]*(?:\r?\n|\Z)",
    re.DOTALL,
)


def _strip_frontmatter(raw_markdown: str) -> str:
    match = _FRONTMATTER_RE.match(raw_markdown)
    if not match:
        return raw_markdown.strip()
    return raw_markdown[match.end() :].strip()


def _keyword_matches(prompt_lower: str, keyword: str) -> bool:
    kw = keyword.strip().lower()
    if not kw:
        return False
    pattern = rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])"
    return bool(re.search(pattern, prompt_lower))


@dataclass(slots=True)
class _LoadedSkill:
    skill_id: str
    name: str
    version: str
    description: str
    triggers: list[str]
    required_tools: list[str]
    instructions: str
    raw_markdown: str
    manifest_path: str
    skill_md_path: str | None

    def metadata_dict(self) -> dict[str, Any]:
        """Lightweight public metadata only (progressive disclosure; no raw filesystem paths)."""
        return {
            "id": self.skill_id,
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "triggers": list(self.triggers),
            "required_tools": list(self.required_tools),
            "has_instructions": bool(self.instructions),
        }

    def full_dict(self) -> dict[str, Any]:
        """Full skill record including SKILL.md procedural instructions (no raw server paths)."""
        data = self.metadata_dict()
        data["instructions"] = self.instructions
        data["raw_markdown"] = self.raw_markdown
        return data


class SkillRegistry:
    """Hot-reloadable registry of modular SCADA engineering skills."""

    def __init__(self, skills_dir: str | Path) -> None:
        self.skills_dir: Path = Path(skills_dir)
        self._skills: dict[str, _LoadedSkill] = {}
        self.reload()

    def reload(self) -> list[dict[str, Any]]:
        """Atomically scan `skills/*/manifest.json` and `SKILL.md` into memory.

        Resilient to a single malformed manifest or unreadable SKILL.md: skips the
        broken skill with a warning and preserves last-known-good state if the whole
        directory fails to load.
        """
        if not self.skills_dir.exists() or not self.skills_dir.is_dir():
            if not self._skills:
                self._skills = {}
            return self.list_skills()

        try:
            children = sorted(self.skills_dir.iterdir(), key=lambda p: p.name)
        except OSError as exc:
            logger.warning("Failed to list skills directory; preserving last-known-good skills: %s", exc)
            return self.list_skills()

        loaded: dict[str, _LoadedSkill] = {}
        had_errors = False

        for child in children:
            if not child.is_dir():
                continue
            manifest_path = child / "manifest.json"
            if not manifest_path.exists():
                continue

            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                if not isinstance(manifest, dict):
                    raise ValueError("manifest.json root must be a JSON object")
                skill_id = str(manifest.get("id") or child.name).strip()
                if not skill_id:
                    skill_id = child.name

                skill_md_path = child / "SKILL.md"
                raw_md = ""
                instructions = ""
                if skill_md_path.exists():
                    raw_md = skill_md_path.read_text(encoding="utf-8")
                    instructions = _strip_frontmatter(raw_md)

                triggers_raw = manifest.get("triggers", [])
                if not isinstance(triggers_raw, list):
                    raise ValueError("manifest.json 'triggers' must be a list")
                tools_raw = manifest.get("required_tools", [])
                if not isinstance(tools_raw, list):
                    raise ValueError("manifest.json 'required_tools' must be a list")

                loaded[skill_id] = _LoadedSkill(
                    skill_id=skill_id,
                    name=str(manifest.get("name") or skill_id),
                    version=str(manifest.get("version") or "1.0.0"),
                    description=str(manifest.get("description") or ""),
                    triggers=[str(t).strip() for t in triggers_raw if str(t).strip()],
                    required_tools=[str(t).strip() for t in tools_raw if str(t).strip()],
                    instructions=instructions,
                    raw_markdown=raw_md,
                    manifest_path=str(manifest_path),
                    skill_md_path=str(skill_md_path) if skill_md_path.exists() else None,
                )
            except (OSError, json.JSONDecodeError, ValueError, TypeError) as exc:
                had_errors = True
                logger.warning("Skipping malformed skill '%s': %s", child.name, exc)

        if had_errors and not loaded and self._skills:
            logger.warning("All skill manifests failed to load; preserving last-known-good skills.")
            return self.list_skills()

        # Atomic swap
        self._skills = dict(sorted(loaded.items(), key=lambda item: item[0]))
        return self.list_skills()

    def list_skills(self) -> list[dict[str, Any]]:
        """Return lightweight public metadata for all skills (progressive disclosure)."""
        return [skill.metadata_dict() for skill in self._skills.values()]

    def get_skill(self, skill_id: str) -> dict[str, Any] | None:
        """Return full skill payload including `SKILL.md` instructions, or None if missing."""
        skill = self._skills.get(skill_id)
        return skill.full_dict() if skill is not None else None

    def match_skills(
        self,
        prompt: str,
        route_skills: Iterable[str] | None = None,
        *,
        max_skills: int = 4,
    ) -> list[dict[str, Any]]:
        """Match skills against user prompt triggers and route-assigned skill hints."""
        prompt_lower = (prompt or "").lower()
        route_skill_list = [s.strip() for s in (route_skills or ()) if s and s.strip()]
        route_skill_set = set(route_skill_list)

        scored: list[tuple[float, int, dict[str, Any]]] = []
        for idx, skill in enumerate(self._skills.values()):
            matched_triggers = [
                trig for trig in skill.triggers if _keyword_matches(prompt_lower, trig)
            ]
            score = 0.0
            from_route = skill.skill_id in route_skill_set
            if from_route:
                route_pos = route_skill_list.index(skill.skill_id)
                score += 5.0 - min(route_pos * 0.1, 1.0)

            for trig in matched_triggers:
                score += 2.0 if (" " in trig or "-" in trig) else 1.25

            if _keyword_matches(prompt_lower, skill.skill_id):
                score += 2.5

            if score <= 0.0:
                continue

            entry = skill.metadata_dict()
            entry["match_score"] = round(score, 2)
            entry["matched_triggers"] = matched_triggers
            entry["from_route"] = from_route
            scored.append((score, -idx, entry))

        scored.sort(key=lambda item: (item[0], item[1]), reverse=True)

        effective_limit = max(max_skills, sum(1 for _, _, e in scored if e["from_route"]))
        return [entry for _, _, entry in scored[:effective_limit]]

    def render_skills_prompt(self, skill_ids: Iterable[str]) -> str:
        """Render full `SKILL.md` procedures for the requested skill IDs."""
        seen: set[str] = set()
        sections: list[str] = []
        for raw_id in skill_ids:
            sid = str(raw_id).strip()
            if not sid or sid in seen:
                continue
            seen.add(sid)
            skill = self._skills.get(sid)
            if skill is None:
                continue
            tools_str = ", ".join(skill.required_tools) if skill.required_tools else "none"
            body = skill.instructions or skill.description
            sections.append(
                f"### Skill: {skill.name} (`{skill.skill_id}` v{skill.version})\n"
                f"Required Tools: {tools_str}\n\n"
                f"{body}"
            )
        if not sections:
            return ""
        return "## Active Engineering Skills\n\n" + "\n\n---\n\n".join(sections)
