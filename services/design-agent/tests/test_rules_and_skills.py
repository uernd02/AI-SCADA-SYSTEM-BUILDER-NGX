"""Unit & integration tests for Rules Engine and Skills Loader."""

from __future__ import annotations

import json
from pathlib import Path

from design_agent.rules_engine import RulesLoader
from design_agent.skills_loader import SkillRegistry

SERVICE_ROOT = Path(__file__).resolve().parents[1]
RULES_DIR = SERVICE_ROOT / "rules"
SKILLS_DIR = SERVICE_ROOT / "skills"


# ---------------------------------------------------------------------------
# RulesLoader
# ---------------------------------------------------------------------------


def test_rules_loader_loads_sorts_and_renders_real_rules() -> None:
    loader = RulesLoader(RULES_DIR)
    rules = loader.list_rules()

    assert [r["id"] for r in rules] == [
        "scada-safety",
        "isa101-design",
        "design-library-format",
        "faceplate-standards",
        "output-quality",
    ]
    assert [r["priority"] for r in rules] == [0, 10, 15, 20, 30]
    # LOW-2: public summary dicts must not expose raw filesystem paths
    for r in rules:
        assert "source_path" not in r

    # Full prompt includes all rules in priority order
    full_prompt = loader.render_rules_prompt()
    assert full_prompt.index("scada-safety") < full_prompt.index("isa101-design")
    assert full_prompt.index("isa101-design") < full_prompt.index("design-library-format")
    assert full_prompt.index("design-library-format") < full_prompt.index("faceplate-standards")
    assert full_prompt.index("faceplate-standards") < full_prompt.index("output-quality")

    # Scoped prompt ALWAYS keeps `global` rules alongside requested scope
    faceplate_prompt = loader.render_rules_prompt(scopes=["faceplate"])
    assert "scada-safety" in faceplate_prompt
    assert "output-quality" in faceplate_prompt
    assert "faceplate-standards" in faceplate_prompt
    assert "isa101-design" not in faceplate_prompt
    assert "design-library-format" not in faceplate_prompt

    scada_design_prompt = loader.render_rules_prompt(scopes=["scada_design"])
    assert "isa101-design" in scada_design_prompt
    assert "design-library-format" in scada_design_prompt
    assert "148×122" in scada_design_prompt


def test_rules_loader_hot_reload(tmp_path: Path) -> None:
    rule_a = tmp_path / "10-alpha.md"
    rule_a.write_text(
        "---\nid: alpha\npriority: 10\nscope: global\nenforcement: mandatory\n---\n# Alpha Rule\n",
        encoding="utf-8",
    )
    loader = RulesLoader(tmp_path)
    assert [r["id"] for r in loader.list_rules()] == ["alpha"]

    # Add higher-priority rule dynamically and hot-reload
    rule_b = tmp_path / "05-beta.md"
    rule_b.write_text(
        "---\nid: beta\npriority: 5\nscope: robotics\nenforcement: advisory\n---\n# Beta Rule\n",
        encoding="utf-8",
    )
    reloaded = loader.reload()
    assert [r["id"] for r in reloaded] == ["beta", "alpha"]
    assert loader.get_rule("beta") is not None
    assert loader.get_rule("beta").enforcement == "advisory"


# ---------------------------------------------------------------------------
# SkillRegistry
# ---------------------------------------------------------------------------


def test_skill_registry_progressive_disclosure_matching_and_rendering() -> None:
    registry = SkillRegistry(SKILLS_DIR)
    listed = registry.list_skills()

    skill_ids = {s["id"] for s in listed}
    assert {
        "design-library-template-craft",
        "digital-twin-builder",
        "robotics-3d-cad",
        "scada-isa101-layout",
        "svg-industrial-symbol",
        "vfd-faceplate-binding",
    }.issubset(skill_ids)

    # Progressive disclosure & LOW-2: list_skills() MUST NOT include SKILL.md body or raw paths
    for item in listed:
        assert "instructions" not in item
        assert "raw_markdown" not in item
        assert "manifest_path" not in item
        assert "skill_md_path" not in item
        assert item["has_instructions"] is True

    # get_skill() returns full SKILL.md instructions without raw filesystem paths
    vfd_skill = registry.get_skill("vfd-faceplate-binding")
    assert vfd_skill is not None
    assert "manifest_path" not in vfd_skill
    assert "skill_md_path" not in vfd_skill
    assert "Siemens V20" in vfd_skill["instructions"]
    assert "catalog_get_registers" in vfd_skill["required_tools"]

    # match_skills prioritizes route_skills and prompt triggers
    matched = registry.match_skills(
        "Bind Siemens V20 VFD faceplate with Run/Stop/Reset and Hz setpoint",
        route_skills=["vfd-faceplate-binding"],
    )
    assert matched[0]["id"] == "vfd-faceplate-binding"
    assert matched[0]["from_route"] is True
    assert "vfd" in matched[0]["matched_triggers"]

    # render_skills_prompt deduplicates and renders full instructions
    prompt_block = registry.render_skills_prompt(
        ["vfd-faceplate-binding", "vfd-faceplate-binding", "unknown-skill"]
    )
    assert prompt_block.count("vfd-faceplate-binding") >= 1
    assert "Active Engineering Skills" in prompt_block
    assert "40100" in prompt_block


def test_skill_registry_hot_reload(tmp_path: Path) -> None:
    registry = SkillRegistry(tmp_path)
    assert registry.list_skills() == []

    skill_dir = tmp_path / "boiler-safety"
    skill_dir.mkdir()
    (skill_dir / "manifest.json").write_text(
        json.dumps(
            {
                "id": "boiler-safety",
                "name": "Boiler Interlock Skill",
                "version": "1.0.0",
                "description": "Adds steam boiler interlocks.",
                "triggers": ["boiler", "steam"],
                "required_tools": ["comm_get_project_tags"],
            }
        ),
        encoding="utf-8",
    )
    (skill_dir / "SKILL.md").write_text(
        "---\nname: boiler-safety\n---\n# Boiler Procedure\n1. Verify high-pressure trip.\n",
        encoding="utf-8",
    )

    reloaded = registry.reload()
    assert len(reloaded) == 1
    assert reloaded[0]["id"] == "boiler-safety"
    full = registry.get_skill("boiler-safety")
    assert full is not None
    assert "high-pressure trip" in full["instructions"]


def test_low5_rules_and_skills_resilient_reload_and_dedup(tmp_path: Path) -> None:
    # Rules: malformed YAML frontmatter + duplicate rule IDs
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    (rules_dir / "01-good.md").write_text(
        "---\nid: safety\npriority: 1\nscope: global\n---\n# Primary Safety\n",
        encoding="utf-8",
    )
    (rules_dir / "02-dup.md").write_text(
        "---\nid: safety\npriority: 50\nscope: global\n---\n# Duplicate Lower Priority\n",
        encoding="utf-8",
    )
    (rules_dir / "03-bad.md").write_text(
        "---\nid: [unclosed\n---\n# Broken\n",
        encoding="utf-8",
    )
    rules_loader = RulesLoader(rules_dir)
    listed_rules = rules_loader.list_rules()
    assert len(listed_rules) == 1
    assert listed_rules[0]["id"] == "safety"
    assert listed_rules[0]["priority"] == 1
    assert "Primary Safety" in rules_loader.render_rules_prompt()

    # Skills: one broken manifest alongside a valid skill
    skills_dir = tmp_path / "skills"
    skills_dir.mkdir()
    good_dir = skills_dir / "good-skill"
    good_dir.mkdir()
    (good_dir / "manifest.json").write_text(
        json.dumps({"id": "good-skill", "name": "Good", "triggers": ["pump"], "required_tools": []}),
        encoding="utf-8",
    )
    bad_dir = skills_dir / "bad-skill"
    bad_dir.mkdir()
    (bad_dir / "manifest.json").write_text("{not-valid-json", encoding="utf-8")

    registry = SkillRegistry(skills_dir)
    listed_skills = registry.list_skills()
    assert [s["id"] for s in listed_skills] == ["good-skill"]

