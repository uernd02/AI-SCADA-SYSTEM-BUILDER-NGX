"""PURE DETERMINISTIC DESIGN QUALITY SCORER — Powers the Hill-Climbing Loop.

Evaluates a SceneBlueprint + GeneratedAssets across 5 engineering dimensions (0..100):
  1. Structural Integrity (nodes, valid edge refs, 2D/3D parity)
  2. Spatial Hygiene (2D bounding-box overlap & 3D footprint clearance)
  3. Tag & Faceplate Safety (write guards, valid writable slots, scaling bounds)
  4. Asset Quality (sanitized SVGs, semantic ports/parts, valid GLB/PNG metadata)
  5. Completeness (requested controls/components present)
"""

from __future__ import annotations

import math
from typing import Iterable

from .contracts import (
    GeneratedAsset,
    QualityScorecard,
    SceneBlueprint,
    SceneNodeSpec,
    VerificationIssue,
)
from .policies import READONLY_ROLES, check_svg_safety, validate_faceplate_safety


def _rect_overlaps_2d(a: SceneNodeSpec, b: SceneNodeSpec, min_gap: float = 20.0) -> bool:
    ax = float(a.pos2d.get("x", 0))
    ay = float(a.pos2d.get("y", 0))
    aw = float(a.pos2d.get("width", 120))
    ah = float(a.pos2d.get("height", 90))

    bx = float(b.pos2d.get("x", 0))
    by = float(b.pos2d.get("y", 0))
    bw = float(b.pos2d.get("width", 120))
    bh = float(b.pos2d.get("height", 90))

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
    return math.dist((float(pa[0]), float(pa[1]), float(pa[2])), (float(pb[0]), float(pb[1]), float(pb[2])))


def _is_v2_library_node(node: SceneNodeSpec) -> bool:
    cid = str(node.componentId or "").strip().lower()
    is_real_id = cid.startswith("v6-") or cid.startswith("ca-")
    w = float(node.pos2d.get("width", 0))
    h = float(node.pos2d.get("height", 0))
    has_v6_meta = isinstance(node.styleOverrides, dict) and isinstance(node.styleOverrides.get("v6"), dict)
    return is_real_id and w == 148.0 and h == 122.0 and has_v6_meta


def evaluate_design_quality(
    blueprint: SceneBlueprint,
    assets: Iterable[GeneratedAsset] = (),
    writable_tag_keys: set[str] | None = None,
    iteration: int = 1,
    target_score: float = 88.0,
) -> QualityScorecard:
    issues: list[VerificationIssue] = []
    node_ids = {n.nodeId for n in blueprint.nodes}
    asset_list = list(assets)

    # 1. Structural Integrity (25 pts)
    struct_score = 25.0
    if not blueprint.nodes and not blueprint.faceplates and not asset_list:
        struct_score = 0.0
        issues.append(
            VerificationIssue(
                severity="critical",
                code="EMPTY_DESIGN",
                message="Blueprint has zero nodes, zero faceplates, and zero generated assets.",
                suggested_fix="Synthesize at least one equipment node, faceplate, or asset matching the user prompt.",
            )
        )
    for node in blueprint.nodes:
        if str(node.componentId or "").strip().lower().startswith("cmp-"):
            struct_score = max(0.0, struct_score - 3.0)
            issues.append(
                VerificationIssue(
                    severity="medium",
                    code="FAKE_COMPONENT_ID",
                    message=f"Node '{node.nodeId}' uses synthetic placeholder componentId '{node.componentId}' instead of a real Design Library v6-*/ca-* ID.",
                    target=node.nodeId,
                    suggested_fix="Replace cmp-* placeholder with a verified Design Library V2 componentId (v6-* or ca-*).",
                )
            )
    if len(blueprint.nodes) >= 3 and len(blueprint.edges) == 0:
        struct_score = max(0.0, struct_score - 5.0)
        issues.append(
            VerificationIssue(
                severity="medium",
                code="MISSING_PLANT_EDGES",
                message=f"Multi-node plant blueprint has {len(blueprint.nodes)} nodes but 0 process/electrical/signal edges.",
                suggested_fix="Connect plant nodes with canonical ports (in/out/signal/power_in/comm) and mediums (fluid/electrical/signal/thermal/mechanical).",
            )
        )
    for edge in blueprint.edges:
        if edge.fromNodeId not in node_ids or edge.toNodeId not in node_ids:
            struct_score = max(0.0, struct_score - 6.0)
            issues.append(
                VerificationIssue(
                    severity="high",
                    code="DANGLING_EDGE",
                    message=f"Edge '{edge.edgeId}' references missing node ({edge.fromNodeId} -> {edge.toNodeId}).",
                    target=edge.edgeId,
                    suggested_fix="Ensure both fromNodeId and toNodeId exist in blueprint.nodes.",
                )
            )

    # 2. Spatial Hygiene (25 pts)
    spatial_score = 25.0
    nodes = blueprint.nodes
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            if nodes[i].layerId != nodes[j].layerId:
                continue
            if _rect_overlaps_2d(nodes[i], nodes[j], min_gap=16.0):
                spatial_score = max(0.0, spatial_score - 6.0)
                issues.append(
                    VerificationIssue(
                        severity="medium",
                        code="OVERLAP_2D",
                        message=f"2D overlap detected between '{nodes[i].nodeId}' and '{nodes[j].nodeId}'.",
                        target=nodes[j].nodeId,
                        suggested_fix="Shift overlapping node right/down by at least 180px on the 2D grid.",
                    )
                )
            if _dist_3d(nodes[i], nodes[j]) < 1.2:
                spatial_score = max(0.0, spatial_score - 5.0)
                issues.append(
                    VerificationIssue(
                        severity="medium",
                        code="OVERLAP_3D",
                        message=f"3D clearance < 1.2m between '{nodes[i].nodeId}' and '{nodes[j].nodeId}'.",
                        target=nodes[j].nodeId,
                        suggested_fix="Separate 3D transforms along X/Z axis by >= 2.5m.",
                    )
                )

    # 3. Tag & Faceplate Safety (25 pts)
    safety_score = 25.0
    seen_fp_keys: set[tuple[str | None, str, str]] = set()
    all_faceplates = []
    for fp in list(blueprint.faceplates) + [n.faceplate for n in blueprint.nodes if n.faceplate is not None]:
        fp_key = (fp.nodeId, fp.profileId, fp.title)
        if fp_key in seen_fp_keys:
            continue
        seen_fp_keys.add(fp_key)
        all_faceplates.append(fp)
    for fp in all_faceplates:
        fp_issues = validate_faceplate_safety(fp, writable_tag_keys=writable_tag_keys)
        for iss in fp_issues:
            issues.append(iss)
            penalty = 10.0 if iss.severity == "critical" else (6.0 if iss.severity == "high" else 3.0)
            safety_score = max(0.0, safety_score - penalty)

    for bnd in blueprint.bindings:
        if bnd.nodeId not in node_ids:
            safety_score = max(0.0, safety_score - 5.0)
            issues.append(
                VerificationIssue(
                    severity="high",
                    code="ORPHAN_BINDING",
                    message=f"Binding '{bnd.bindingId}' targets unknown node '{bnd.nodeId}'.",
                    target=bnd.bindingId,
                    suggested_fix="Attach binding to a valid nodeId in blueprint.nodes.",
                )
            )
        if bnd.behaviorType == "write_command":
            if bnd.writeGuard is None or not bnd.writeGuard.enabled:
                safety_score = max(0.0, safety_score - 6.0)
                issues.append(
                    VerificationIssue(
                        severity="high",
                        code="WRITE_BINDING_MISSING_GUARD",
                        message=f"Write binding '{bnd.bindingId}' ({bnd.tagKey}) is missing an enabled writeGuard.",
                        target=bnd.bindingId,
                        suggested_fix="Attach enabled writeGuard with min/max bounds and allowedRoles.",
                    )
                )
            else:
                wg = bnd.writeGuard
                if wg.min is not None and wg.max is not None and wg.min >= wg.max:
                    safety_score = max(0.0, safety_score - 5.0)
                    issues.append(
                        VerificationIssue(
                            severity="high",
                            code="WRITE_GUARD_INVALID_BOUNDS",
                            message=f"Write binding '{bnd.bindingId}' has invalid writeGuard bounds (min={wg.min} >= max={wg.max}).",
                            target=bnd.bindingId,
                            suggested_fix="Ensure writeGuard.min < writeGuard.max.",
                        )
                    )
                bad_roles = [r for r in wg.allowedRoles if str(r).strip().lower() in READONLY_ROLES]
                if bad_roles:
                    safety_score = max(0.0, safety_score - 8.0)
                    issues.append(
                        VerificationIssue(
                            severity="critical",
                            code="WRITE_GUARD_READONLY_ROLE",
                            message=f"Write binding '{bnd.bindingId}' grants write access to read-only roles: {bad_roles}.",
                            target=bnd.bindingId,
                            suggested_fix="Remove viewer/readonly/guest from writeGuard.allowedRoles.",
                        )
                    )

    # 4. Asset Quality (15 pts)
    asset_score = 15.0
    for asset in asset_list:
        if asset.kind == "svg":
            svg_issues = check_svg_safety(asset.content_text or "")
            for iss in svg_issues:
                issues.append(iss)
                asset_score = max(0.0, asset_score - (8.0 if iss.severity == "critical" else 3.0))
        elif asset.kind in {"glb", "png"} and not asset.content_base64:
            asset_score = max(0.0, asset_score - 8.0)
            issues.append(
                VerificationIssue(
                    severity="high",
                    code="ASSET_EMPTY_PAYLOAD",
                    message=f"Binary asset '{asset.filename}' is missing base64 content.",
                    target=asset.asset_id,
                    suggested_fix="Populate content_base64 from the binary generator.",
                )
            )

    # 5. Completeness & Digital Twin / Design Library V2 Richness (10 pts)
    completeness = 10.0
    if blueprint.nodes and not blueprint.bindings and not all_faceplates and not asset_list:
        completeness = 6.0
        issues.append(
            VerificationIssue(
                severity="low",
                code="NO_BINDINGS_OR_FACEPLATES",
                message="Scene has equipment nodes but no live tag bindings or faceplates configured.",
                suggested_fix="Attach telemetry/command bindings or faceplate configs if comm tags are available.",
            )
        )
    elif len(blueprint.nodes) >= 3 and not blueprint.bindings:
        completeness = max(0.0, completeness - 4.0)
        issues.append(
            VerificationIssue(
                severity="medium",
                code="MULTI_NODE_MISSING_BINDINGS",
                message=f"Multi-node plant blueprint ({len(blueprint.nodes)} nodes) has zero live tag bindings.",
                suggested_fix="Attach semantic tag bindings (liquid_fill, rotate_rpm, flow_animate, value_badge, color_state).",
            )
        )

    v2_parity_ratio = (
        sum(1 for n in blueprint.nodes if _is_v2_library_node(n)) / len(blueprint.nodes)
        if blueprint.nodes
        else 0.0
    )
    v2_bonus = 2.0 if (blueprint.nodes and v2_parity_ratio >= 0.8) else 0.0

    total = round(
        max(0.0, min(100.0, struct_score + spatial_score + safety_score + asset_score + completeness + v2_bonus)),
        2,
    )
    has_critical = any(i.severity == "critical" for i in issues)
    return QualityScorecard(
        total_score=total,
        breakdown={
            "structural": round(struct_score, 2),
            "spatial": round(spatial_score, 2),
            "safety_and_faceplate": round(safety_score, 2),
            "assets": round(asset_score, 2),
            "completeness": round(completeness, 2),
            "v2_library_parity": round(v2_parity_ratio * 100.0, 2),
        },
        issues=issues,
        iteration=iteration,
        passed=(not has_critical and total >= target_score),
    )
