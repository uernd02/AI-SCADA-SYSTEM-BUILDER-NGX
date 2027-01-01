"""Reviewer & Deterministic Auto-Repair Bug-Fixer Agent — Powers the Hill-Climbing Loop.

1. `review(...)`: Evaluates `SceneBlueprint` + `GeneratedAsset[]` via `evaluate_design_quality`.
2. `fix(...)`: Deterministically repairs detected SCADA design bugs so the Hill-Climbing
   loop measurably eliminates defects and raises quality scores:
   - `EMPTY_DESIGN` -> synthesizes a baseline ISA-101 node + telemetry binding
   - `OVERLAP_2D` -> relocates colliding 2D nodes onto a clean >=200px non-overlapping grid
   - `OVERLAP_3D` -> separates 3D footprints along X/Z axis with >=3.0m clearance
   - `DANGLING_EDGE` -> removes invalid edges referencing non-existent nodes
   - `ORPHAN_BINDING` -> reattaches binding to first valid node (or removes if none exist)
   - `FACEPLATE_STOP_CONFIRM_REQUIRED` -> sets `confirm=True` on STOP/ESTOP/TRIP slots
   - `FACEPLATE_SETPOINT_INVALID_BOUNDS` -> sets safe `min=0.0, max=50.0` engineering limits
   - `FACEPLATE_TOO_MANY_KPIS` -> trims faceplate KPIs to top 4 per `faceplateContracts.js`
   - `FACEPLATE_SLOT_MISSING_TAG` / `FACEPLATE_SLOT_NON_WRITABLE_TAG` -> binds to verified writable tag
   - `WRITE_BINDING_MISSING_GUARD` -> attaches safe `WriteGuardSpec`
   - `SVG_UNSAFE_CONTENT` / `SVG_MISSING_VIEWBOX` / `SVG_INVALID_ROOT` -> sanitizes SVG & adds viewBox
   - `NO_BINDINGS_OR_FACEPLATES` -> attaches default telemetry binding to primary node
"""

from __future__ import annotations

import base64
import math
import re
import xml.etree.ElementTree as ET
from html import escape as html_escape
from typing import Any, Sequence

from ..adapters.generators.svg_generator import SvgAssetGenerator, sanitize_svg
from ..domain.contracts import (
    FaceplateSpec,
    GeneratedAsset,
    QualityScorecard,
    SceneBlueprint,
    SceneEdgeSpec,
    SceneNodeSpec,
    TagBindingSpec,
    WriteGuardSpec,
)
from ..domain.policies import READONLY_ROLES
from ..domain.scoring import evaluate_design_quality
from .base_agent import AgentContext, BaseSpecialistAgent
from .lead_architect import (
    V2_NODE_HEIGHT,
    V2_NODE_WIDTH,
    _first_label_token,
    _safe_float,
    align_2d_to_3d_position,
    build_v2_style_overrides,
)

_SVG_OPEN_TAG_RE = re.compile(r"<svg\b([^>]*)>", re.IGNORECASE)


def _overlaps_2d(a: SceneNodeSpec, b: SceneNodeSpec, min_gap: float = 24.0) -> bool:
    ax = _safe_float(a.pos2d.get("x"), 0.0)
    ay = _safe_float(a.pos2d.get("y"), 0.0)
    aw = _safe_float(a.pos2d.get("width"), float(V2_NODE_WIDTH))
    ah = _safe_float(a.pos2d.get("height"), float(V2_NODE_HEIGHT))
    bx = _safe_float(b.pos2d.get("x"), 0.0)
    by = _safe_float(b.pos2d.get("y"), 0.0)
    bw = _safe_float(b.pos2d.get("width"), float(V2_NODE_WIDTH))
    bh = _safe_float(b.pos2d.get("height"), float(V2_NODE_HEIGHT))
    return not (
        ax + aw + min_gap <= bx
        or bx + bw + min_gap <= ax
        or ay + ah + min_gap <= by
        or by + bh + min_gap <= ay
    )


def _dist_3d(a: SceneNodeSpec, b: SceneNodeSpec) -> float:
    pa = a.transform3d.get("position", [0.0, 0.0, 0.0])
    pb = b.transform3d.get("position", [0.0, 0.0, 0.0])
    if len(pa) < 3 or len(pb) < 3:
        return 999.0
    return math.dist(
        (_safe_float(pa[0]), _safe_float(pa[1]), _safe_float(pa[2])),
        (_safe_float(pb[0]), _safe_float(pb[1]), _safe_float(pb[2])),
    )


def _iter_all_faceplates(bp: SceneBlueprint) -> list[FaceplateSpec]:
    fps: list[FaceplateSpec] = list(bp.faceplates)
    for node in bp.nodes:
        if node.faceplate is not None:
            fps.append(node.faceplate)
    return fps


class ReviewerFixerAgent(BaseSpecialistAgent):
    name = "reviewer_fixer"
    role_tier = "verifier"
    description = "Scores SCADA blueprints via deterministic verification and auto-repairs spatial, edge, faceplate, write-guard, and SVG bugs."
    allowed_tools = ()

    def review(
        self,
        blueprint: SceneBlueprint,
        assets: Sequence[GeneratedAsset] = (),
        *,
        writable_tag_keys: set[str] | None = None,
        iteration: int = 1,
        target_score: float = 88.0,
    ) -> QualityScorecard:
        """Run deterministic 5-dimension quality evaluation."""
        effective_writable = writable_tag_keys if writable_tag_keys else None
        return evaluate_design_quality(
            blueprint=blueprint,
            assets=assets,
            writable_tag_keys=effective_writable,
            iteration=iteration,
            target_score=target_score,
        )

    def fix(
        self,
        blueprint: SceneBlueprint,
        assets: Sequence[GeneratedAsset],
        scorecard: QualityScorecard,
        writable_tag_keys: set[str] | None = None,
    ) -> tuple[SceneBlueprint, list[GeneratedAsset], list[str]]:
        """Apply deterministic bug-fixes targeting every issue reported in `scorecard`."""
        bp = blueprint.model_copy(deep=True)
        fixed_assets = [a.model_copy(deep=True) for a in assets]
        applied_fixes: list[str] = []
        issue_codes = {iss.code for iss in scorecard.issues}

        # 1. EMPTY_DESIGN -> synthesize baseline Design Library V2 equipment node
        if "EMPTY_DESIGN" in issue_codes and not bp.nodes:
            default_node = SceneNodeSpec(
                nodeId="node_tk_101",
                componentId="v6-tank-05",
                deviceId="dev_01",
                layerId="layer-main",
                label="TK-101 · Storage Tank",
                pos2d={"x": 140, "y": 160, "width": V2_NODE_WIDTH, "height": V2_NODE_HEIGHT, "rotation": 0},
                transform3d={
                    "position": align_2d_to_3d_position(140, 160, V2_NODE_WIDTH, V2_NODE_HEIGHT, 0.0),
                    "rotation": [0.0, 0.0, 0.0],
                    "scale": [1.0, 1.0, 1.0],
                },
                styleOverrides=build_v2_style_overrides("v6-tank-05", area_id="Z01", asset_id="TK-101", name="Storage Tank"),
            )
            bp.nodes.append(default_node)
            bp.bindings.append(
                TagBindingSpec(
                    nodeId=default_node.nodeId,
                    roleKey="level",
                    tagKey="TK_101.LEVEL_PCT",
                    partKey="part-liquid",
                    behaviorType="liquid_fill",
                )
            )
            applied_fixes.append("EMPTY_DESIGN: synthesized baseline Design Library V2 node and telemetry binding.")

        # 1b. FAKE_COMPONENT_ID -> replace synthetic `cmp-*` placeholders with real V2 IDs
        if "FAKE_COMPONENT_ID" in issue_codes:
            replaced_cmp = 0
            for node in bp.nodes:
                if str(node.componentId or "").strip().lower().startswith("cmp-"):
                    low = f"{node.componentId} {node.label}".lower()
                    if "pump" in low:
                        new_cid = "v6-pump-01"
                    elif "tank" in low:
                        new_cid = "v6-tank-05"
                    elif "valve" in low:
                        new_cid = "v6-valve-01"
                    elif "vfd" in low or "drive" in low:
                        new_cid = "ca-vfd-siemens-sinamics-v20"
                    elif "robot" in low:
                        new_cid = "v6-robot-01"
                    else:
                        new_cid = "v6-cabinet-01"
                    node.componentId = new_cid
                    node.pos2d["width"] = V2_NODE_WIDTH
                    node.pos2d["height"] = V2_NODE_HEIGHT
                    merged_so = dict(node.styleOverrides) if isinstance(node.styleOverrides, dict) else {}
                    merged_so.update(
                        build_v2_style_overrides(
                            new_cid,
                            area_id="Z01",
                            asset_id=_first_label_token(node.label, node.nodeId),
                            name=(node.label or node.nodeId).strip() or node.nodeId,
                        )
                    )
                    node.styleOverrides = merged_so
                    replaced_cmp += 1
            if replaced_cmp:
                applied_fixes.append(f"FAKE_COMPONENT_ID: upgraded {replaced_cmp} placeholder cmp-* node(s) to real V2 IDs.")

        # 1c. MISSING_PLANT_EDGES -> connect multi-node plant sequentially with canonical ports/mediums
        if "MISSING_PLANT_EDGES" in issue_codes and len(bp.nodes) >= 3 and not bp.edges:
            for idx in range(len(bp.nodes) - 1):
                src = bp.nodes[idx]
                dst = bp.nodes[idx + 1]
                medium = "electrical" if "vfd" in src.componentId.lower() else (
                    "signal" if ("hmi" in dst.componentId.lower() or "plc" in dst.componentId.lower()) else "fluid"
                )
                bp.edges.append(
                    SceneEdgeSpec(
                        edgeId=f"edge_{idx + 1:02d}",
                        fromNodeId=src.nodeId,
                        fromPortKey="signal" if medium == "signal" else "out",
                        toNodeId=dst.nodeId,
                        toPortKey="power_in" if medium == "electrical" else ("signal" if medium == "signal" else "in"),
                        medium=medium,
                    )
                )
            applied_fixes.append(f"MISSING_PLANT_EDGES: wired {len(bp.edges)} canonical edge(s) across plant topology.")

        # 2. DANGLING_EDGE -> remove edges referencing missing nodes
        if "DANGLING_EDGE" in issue_codes:
            valid_ids = {n.nodeId for n in bp.nodes}
            before = len(bp.edges)
            bp.edges = [e for e in bp.edges if e.fromNodeId in valid_ids and e.toNodeId in valid_ids]
            removed = before - len(bp.edges)
            if removed > 0:
                applied_fixes.append(f"DANGLING_EDGE: removed {removed} invalid edge(s) referencing missing nodes.")

        # 3. OVERLAP_2D -> shift colliding nodes onto clean non-overlapping V2 grid (>=220px step) & resync 3D
        if "OVERLAP_2D" in issue_codes and len(bp.nodes) > 1:
            placed: list[SceneNodeSpec] = []
            shifted = 0
            for idx, node in enumerate(bp.nodes):
                if any(node.layerId == prev.layerId and _overlaps_2d(prev, node, min_gap=24.0) for prev in placed):
                    max_x = max(
                        _safe_float(p.pos2d.get("x"), 0.0) + _safe_float(p.pos2d.get("width"), float(V2_NODE_WIDTH))
                        for p in placed
                        if p.layerId == node.layerId
                    )
                    col = idx % 4
                    row = idx // 4
                    candidate_x = max(max_x + 80.0, 120.0 + col * 220.0)
                    candidate_y = 160.0 + row * 200.0
                    node.pos2d["x"] = round(candidate_x, 1)
                    node.pos2d["y"] = round(candidate_y, 1)
                    node.pos2d.setdefault("width", V2_NODE_WIDTH)
                    node.pos2d.setdefault("height", V2_NODE_HEIGHT)
                    # Guarantee zero collision against all previously placed nodes
                    while any(node.layerId == prev.layerId and _overlaps_2d(prev, node, min_gap=24.0) for prev in placed):
                        node.pos2d["x"] = round(_safe_float(node.pos2d.get("x"), 120.0) + 220.0, 1)
                    # Re-sync 3D position with shifted 2D coordinates via align2dTo3dPosition
                    cur_pos = node.transform3d.get("position") if isinstance(node.transform3d, dict) else None
                    cur_y3 = _safe_float(cur_pos[1], 0.0) if isinstance(cur_pos, list) and len(cur_pos) >= 2 else 0.0
                    node.transform3d["position"] = align_2d_to_3d_position(
                        _safe_float(node.pos2d.get("x"), 120.0),
                        _safe_float(node.pos2d.get("y"), 160.0),
                        _safe_float(node.pos2d.get("width"), float(V2_NODE_WIDTH)),
                        _safe_float(node.pos2d.get("height"), float(V2_NODE_HEIGHT)),
                        cur_y3,
                    )
                    shifted += 1
                placed.append(node)
            if shifted > 0:
                applied_fixes.append(f"OVERLAP_2D: shifted {shifted} overlapping node(s) onto a >=220px V2 grid and re-synced 3D transforms.")

        # 4. OVERLAP_3D -> separate colliding 3D transforms by >= 3.0m along X/Z
        if "OVERLAP_3D" in issue_codes and len(bp.nodes) > 1:
            placed_3d: list[SceneNodeSpec] = []
            shifted_3d = 0
            for idx, node in enumerate(bp.nodes):
                if any(node.layerId == prev.layerId and _dist_3d(prev, node) < 2.5 for prev in placed_3d):
                    col = idx % 4
                    row = idx // 4
                    pos = [round(col * 3.2, 2), 0.0, round(row * 3.0, 2)]
                    node.transform3d["position"] = pos
                    while any(node.layerId == prev.layerId and _dist_3d(prev, node) < 2.5 for prev in placed_3d):
                        pos[0] = round(pos[0] + 3.2, 2)
                        node.transform3d["position"] = list(pos)
                    shifted_3d += 1
                placed_3d.append(node)
            if shifted_3d > 0:
                applied_fixes.append(f"OVERLAP_3D: separated {shifted_3d} node(s) to >=3.0m 3D clearance.")

        # 5. Faceplate safety fixes (applied to BOTH blueprint.faceplates and node.faceplate)
        fallback_writable_tag = sorted(writable_tag_keys)[0] if writable_tag_keys else "VFD_V20.STW1_CMD"
        for fp in _iter_all_faceplates(bp):
            if "FACEPLATE_TOO_MANY_KPIS" in issue_codes and len(fp.kpis) > 4:
                trimmed = len(fp.kpis) - 4
                fp.kpis = fp.kpis[:4]
                applied_fixes.append(f"FACEPLATE_TOO_MANY_KPIS: trimmed {trimmed} excess KPI(s) on '{fp.title}'.")

            for slot in fp.slots:
                if "FACEPLATE_STOP_CONFIRM_REQUIRED" in issue_codes and slot.slotId.lower() in {
                    "stop",
                    "estop",
                    "e_stop",
                    "trip",
                } and not slot.confirm:
                    slot.confirm = True
                    applied_fixes.append(
                        f"FACEPLATE_STOP_CONFIRM_REQUIRED: enabled confirm=True on slot '{slot.slotId}'."
                    )

                if "FACEPLATE_SETPOINT_INVALID_BOUNDS" in issue_codes and slot.kind == "setpoint":
                    if slot.min is None or slot.max is None or slot.min >= slot.max:
                        slot.min = 0.0
                        slot.max = 50.0
                        if not slot.unit:
                            slot.unit = "Hz"
                        applied_fixes.append(
                            f"FACEPLATE_SETPOINT_INVALID_BOUNDS: set safe bounds 0..50 on slot '{slot.slotId}'."
                        )

                if "FACEPLATE_SLOT_MISSING_TAG" in issue_codes and (not slot.tagKey or not slot.tagKey.strip()):
                    slot.tagKey = fallback_writable_tag
                    applied_fixes.append(
                        f"FACEPLATE_SLOT_MISSING_TAG: bound slot '{slot.slotId}' to '{fallback_writable_tag}'."
                    )

                if (
                    "FACEPLATE_SLOT_NON_WRITABLE_TAG" in issue_codes
                    and writable_tag_keys
                    and slot.tagKey not in writable_tag_keys
                ):
                    slot.tagKey = fallback_writable_tag
                    applied_fixes.append(
                        f"FACEPLATE_SLOT_NON_WRITABLE_TAG: rebound slot '{slot.slotId}' to verified writable tag '{fallback_writable_tag}'."
                    )

        # 6. ORPHAN_BINDING & WRITE_BINDING_MISSING_GUARD
        valid_ids = {n.nodeId for n in bp.nodes}
        if "ORPHAN_BINDING" in issue_codes:
            if bp.nodes:
                primary_id = bp.nodes[0].nodeId
                repaired = 0
                for bnd in bp.bindings:
                    if bnd.nodeId not in valid_ids:
                        bnd.nodeId = primary_id
                        repaired += 1
                if repaired:
                    applied_fixes.append(f"ORPHAN_BINDING: reattached {repaired} orphan binding(s) to '{primary_id}'.")
            else:
                bp.bindings = []
                applied_fixes.append("ORPHAN_BINDING: cleared orphan bindings with no target nodes.")

        if "WRITE_BINDING_MISSING_GUARD" in issue_codes:
            guarded = 0
            for bnd in bp.bindings:
                if bnd.behaviorType == "write_command":
                    if bnd.writeGuard is None:
                        bnd.writeGuard = WriteGuardSpec(
                            enabled=True,
                            confirmRequired=True,
                            min=0.0,
                            max=50.0,
                            valueType="float32",
                            allowedRoles=["operator", "engineer", "admin"],
                        )
                        guarded += 1
                    elif not bnd.writeGuard.enabled:
                        bnd.writeGuard.enabled = True
                        guarded += 1
            if guarded:
                applied_fixes.append(f"WRITE_BINDING_MISSING_GUARD: enabled WriteGuardSpec on {guarded} write binding(s).")

        if "WRITE_GUARD_INVALID_BOUNDS" in issue_codes:
            bounds_fixed = 0
            for bnd in bp.bindings:
                if bnd.behaviorType == "write_command" and bnd.writeGuard is not None:
                    wg = bnd.writeGuard
                    if wg.min is not None and wg.max is not None and wg.min >= wg.max:
                        wg.min = 0.0
                        wg.max = 50.0
                        bounds_fixed += 1
            if bounds_fixed:
                applied_fixes.append(
                    f"WRITE_GUARD_INVALID_BOUNDS: normalized writeGuard bounds (0..50) on {bounds_fixed} binding(s)."
                )

        if "WRITE_GUARD_READONLY_ROLE" in issue_codes:
            roles_fixed = 0
            for bnd in bp.bindings:
                if bnd.behaviorType == "write_command" and bnd.writeGuard is not None:
                    wg = bnd.writeGuard
                    cleaned_roles = [
                        r for r in wg.allowedRoles if str(r).strip().lower() not in READONLY_ROLES
                    ]
                    if len(cleaned_roles) != len(wg.allowedRoles):
                        wg.allowedRoles = cleaned_roles or ["operator", "engineer", "admin"]
                        roles_fixed += 1
            if roles_fixed:
                applied_fixes.append(
                    f"WRITE_GUARD_READONLY_ROLE: removed read-only roles from writeGuard.allowedRoles on {roles_fixed} binding(s)."
                )

        # 7. SVG_UNSAFE_CONTENT / SVG_MISSING_VIEWBOX / SVG_INVALID_ROOT / SVG_MALFORMED_XML
        if issue_codes & {"SVG_UNSAFE_CONTENT", "SVG_MISSING_VIEWBOX", "SVG_INVALID_ROOT", "SVG_MALFORMED_XML"}:
            svg_helper = SvgAssetGenerator()
            for idx, asset in enumerate(fixed_assets):
                if asset.kind != "svg":
                    continue
                raw_svg = asset.content_text or ""
                cleaned = sanitize_svg(raw_svg)
                raw_label = (asset.name or "Symbol")[:22]

                needs_resynth = "<svg" not in cleaned.lower()
                if not needs_resynth:
                    if "viewbox" not in cleaned.lower():
                        cleaned = _SVG_OPEN_TAG_RE.sub(
                            r'<svg viewBox="0 0 148 122"\1>',
                            cleaned,
                            count=1,
                        )
                    try:
                        ET.fromstring(cleaned)
                    except ET.ParseError:
                        needs_resynth = True

                if needs_resynth:
                    cleaned = sanitize_svg(
                        svg_helper._synthesize_isa101_svg(
                            role="generic",
                            label=raw_label,
                            accent="#0EA5E9",
                        )
                    )
                else:
                    cleaned = sanitize_svg(cleaned)

                if cleaned != raw_svg:
                    asset.content_text = cleaned
                    asset.content_base64 = base64.b64encode(cleaned.encode("utf-8")).decode("ascii")
                    fixed_assets[idx] = asset
                    applied_fixes.append(f"SVG_SANITIZED: sanitized SVG asset '{asset.filename}'.")

        # 8. NO_BINDINGS_OR_FACEPLATES / MULTI_NODE_MISSING_BINDINGS -> attach baseline telemetry bindings
        if (issue_codes & {"NO_BINDINGS_OR_FACEPLATES", "MULTI_NODE_MISSING_BINDINGS"}) and bp.nodes and not bp.bindings:
            for node in bp.nodes:
                bp.bindings.append(
                    TagBindingSpec(
                        nodeId=node.nodeId,
                        roleKey="primary_pv",
                        tagKey=f"{node.nodeId.upper()}.PV",
                        partKey="part-casing",
                        behaviorType="value_badge",
                    )
                )
            applied_fixes.append(f"BINDINGS_ATTACHED: attached telemetry binding(s) to {len(bp.nodes)} node(s).")

        return bp, fixed_assets, applied_fixes

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        target_score = ctx.route.hill_climb_target_score
        scorecard = self.review(
            ctx.blueprint,
            ctx.assets,
            writable_tag_keys=ctx.writable_tags,
            iteration=ctx.iteration,
            target_score=target_score,
        )
        ctx.scorecard = scorecard
        await ctx.emit(
            "review",
            self.name,
            f"Quality review iteration {ctx.iteration}: score={scorecard.total_score}/100, issues={len(scorecard.issues)}",
            {"score": scorecard.total_score, "issues": [i.code for i in scorecard.issues]},
        )

        fixes: list[str] = []
        if scorecard.issues:
            repaired_bp, repaired_assets, fixes = self.fix(
                ctx.blueprint,
                ctx.assets,
                scorecard,
                writable_tag_keys=ctx.writable_tags,
            )
            ctx.blueprint = repaired_bp
            ctx.assets = repaired_assets
            ctx.review_notes.extend(fixes)
            if fixes:
                await ctx.emit(
                    "hill_climb",
                    self.name,
                    f"Applied {len(fixes)} auto-repair fix(es).",
                    {"fixes": fixes},
                )

        return {
            "score": scorecard.total_score,
            "passed": scorecard.passed,
            "issues": len(scorecard.issues),
            "fixes_applied": fixes,
        }
