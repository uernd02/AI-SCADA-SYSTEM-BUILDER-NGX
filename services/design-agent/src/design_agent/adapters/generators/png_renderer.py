"""PNG Blueprint & Faceplate Preview Renderer (Pillow, offloaded via asyncio.to_thread).

Renders a crisp ISA-101 light-slate engineering canvas matching MERGE Design Studio's
visual aesthetic:
  - Zone header bar with quality score & node/edge summary
  - Medium-colored orthogonal piping (`#0ea5e9` fluid, `#d97706` electrical,
    `#6366f1` signal, `#ef4444` thermal, `#06b6d4` air, `#64748b` mechanical)
  - Crisp equipment cards displaying ISA tag ID, real V2 `componentId`, port dots,
    and status pill
  - Dedicated right-hand Faceplate Inspector panel with KPI tiles & command buttons
"""

from __future__ import annotations

import asyncio
import base64
import io
import math
import re
from typing import Any

from PIL import Image, ImageDraw

from ...domain.contracts import GeneratedAsset, SceneBlueprint

_MEDIUM_COLORS: dict[str, tuple[int, int, int]] = {
    "fluid": (14, 165, 233),      # #0ea5e9
    "water": (14, 165, 233),      # #0ea5e9
    "electrical": (217, 119, 6),  # #d97706
    "power": (217, 119, 6),       # #d97706
    "signal": (99, 102, 241),     # #6366f1
    "thermal": (239, 68, 68),     # #ef4444
    "steam": (239, 68, 68),       # #ef4444
    "air": (6, 182, 212),         # #06b6d4
    "mechanical": (100, 116, 139),  # #64748b
    "material": (100, 116, 139),    # #64748b
}


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "preview").lower()).strip("-")
    return slug or "preview"


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


class PngPreviewRenderer:
    kind = "png"

    async def generate(self, spec: dict[str, Any]) -> GeneratedAsset:
        return await asyncio.to_thread(self._render_sync, spec)

    def _render_sync(self, spec: dict[str, Any]) -> GeneratedAsset:
        name = str(spec.get("name") or "SCADA Preview").strip()
        try:
            raw_w = int(spec.get("width", 1040))
        except (TypeError, ValueError):
            raw_w = 1040
        try:
            raw_h = int(spec.get("height", 580))
        except (TypeError, ValueError):
            raw_h = 580
        width = max(480, min(2560, raw_w))
        height = max(320, min(1440, raw_h))

        raw_bp = spec.get("blueprint")
        blueprint = raw_bp if isinstance(raw_bp, SceneBlueprint) else SceneBlueprint.model_validate(raw_bp or {})
        score = spec.get("score")
        fps = list(blueprint.faceplates) + [n.faceplate for n in blueprint.nodes if n.faceplate is not None]

        # ISA-101 light-slate engineering canvas (#f1f5f9)
        img = Image.new("RGB", (width, height), color=(241, 245, 249))
        draw = ImageDraw.Draw(img)

        # Subtle engineering grid (#e2e8f0)
        for x in range(0, width, 40):
            draw.line([(x, 44), (x, height - 28)], fill=(226, 232, 240), width=1)
        for y in range(44, height - 28, 40):
            draw.line([(0, y), (width, y)], fill=(226, 232, 240), width=1)

        # Top Zone Header Bar (#0f172a with #0ea5e9 accent)
        draw.rectangle([(0, 0), (width, 44)], fill=(15, 23, 42))
        draw.line([(0, 44), (width, 44)], fill=(14, 165, 233), width=2)
        zone_name = blueprint.layers[0].get("name") if blueprint.layers and isinstance(blueprint.layers[0], dict) else ""
        header_label = f"MERGE DESIGN STUDIO V2  |  {blueprint.name[:44]}"
        if zone_name and zone_name.lower() not in blueprint.name.lower():
            header_label += f"  [{str(zone_name)[:26]}]"
        draw.text((16, 15), header_label, fill=(248, 250, 252))

        badge_x = width - 196
        if score is not None:
            draw.rounded_rectangle([(badge_x, 9), (width - 14, 35)], radius=6, fill=(16, 185, 129))
            draw.text((badge_x + 12, 16), f"QUALITY {score}/100", fill=(255, 255, 255))
        else:
            draw.rounded_rectangle([(badge_x, 9), (width - 14, 35)], radius=6, fill=(30, 41, 59), outline=(56, 189, 248))
            draw.text((badge_x + 12, 16), f"{len(blueprint.nodes)} NODES · {len(blueprint.edges)} EDGES", fill=(226, 232, 240))

        # Equipment topology area
        node_anchors: dict[str, tuple[float, float, float, float]] = {}
        if blueprint.nodes:
            xs = [_safe_float(n.pos2d.get("x"), 0.0) for n in blueprint.nodes]
            ys = [_safe_float(n.pos2d.get("y"), 0.0) for n in blueprint.nodes]
            max_x = max(_safe_float(n.pos2d.get("x"), 0.0) + _safe_float(n.pos2d.get("width"), 148.0) for n in blueprint.nodes)
            max_y = max(_safe_float(n.pos2d.get("y"), 0.0) + _safe_float(n.pos2d.get("height"), 122.0) for n in blueprint.nodes)
            min_x, min_y = min(xs), min(ys)
            span_x = max(260.0, max_x - min_x)
            span_y = max(200.0, max_y - min_y)
            pad_x, pad_y = 38.0, 68.0
            fp_panel_w = 272.0 if fps else 0.0
            avail_w = max(180.0, width - 2 * pad_x - fp_panel_w)
            avail_h = max(140.0, height - pad_y - 46.0)
            scale = max(0.25, min(1.05, avail_w / span_x, avail_h / span_y))

            rects: list[tuple[Any, float, float, float, float]] = []
            for n in blueprint.nodes:
                nx = pad_x + (_safe_float(n.pos2d.get("x"), 0.0) - min_x) * scale
                ny = pad_y + (_safe_float(n.pos2d.get("y"), 0.0) - min_y) * scale
                nw = max(84.0, _safe_float(n.pos2d.get("width"), 148.0) * scale)
                nh = max(64.0, _safe_float(n.pos2d.get("height"), 122.0) * scale)
                node_anchors[n.nodeId] = (nx, ny, nw, nh)
                rects.append((n, nx, ny, nw, nh))

            # Medium-colored orthogonal piping
            for e in blueprint.edges:
                a1 = node_anchors.get(e.fromNodeId)
                a2 = node_anchors.get(e.toNodeId)
                if a1 and a2:
                    color = _MEDIUM_COLORS.get(str(e.medium or "fluid").lower(), (14, 165, 233))
                    p1 = (a1[0] + a1[2], a1[1] + a1[3] * 0.62)
                    p2 = (a2[0], a2[1] + a2[3] * 0.62)
                    if str(e.medium or "").lower() == "signal":
                        p1 = (a1[0] + a1[2] * 0.5, a1[1])
                        p2 = (a2[0] + a2[2] * 0.5, a2[1])
                        mid_y = min(p1[1], p2[1]) - 14.0
                        draw.line([p1, (p1[0], mid_y), (p2[0], mid_y), p2], fill=color, width=2)
                    else:
                        mid_x = (p1[0] + p2[0]) / 2.0
                        draw.line([p1, (mid_x, p1[1]), (mid_x, p2[1]), p2], fill=color, width=3)

            # Crisp Design Studio equipment cards
            for n, nx, ny, nw, nh in rects:
                v6_meta = n.styleOverrides.get("v6") if isinstance(n.styleOverrides, dict) else None
                raw_asset_id = v6_meta.get("assetId") if isinstance(v6_meta, dict) else None
                fallback_tag = (n.label or n.nodeId).split("·")[0].strip() or n.nodeId
                asset_tag = str(raw_asset_id or fallback_tag)[:12]
                card_outline = (16, 185, 129) if n.faceplate else (148, 163, 184)
                # Subtle shadow
                draw.rounded_rectangle([(nx + 3, ny + 3), (nx + nw + 3, ny + nh + 3)], radius=8, fill=(203, 213, 225))
                # Card body
                draw.rounded_rectangle([(nx, ny), (nx + nw, ny + nh)], radius=8, fill=(255, 255, 255), outline=card_outline, width=2)
                # Header strip inside card
                draw.rounded_rectangle([(nx + 2, ny + 2), (nx + nw - 2, ny + 22)], radius=6, fill=(241, 245, 249))
                draw.text((nx + 8, ny + 6), asset_tag, fill=(15, 23, 42))
                # Status pill
                pill_col = (16, 185, 129) if n.faceplate else (14, 165, 233)
                draw.rounded_rectangle([(nx + nw - 34, ny + 5), (nx + nw - 6, ny + 18)], radius=4, fill=pill_col)
                draw.text((nx + nw - 30, ny + 6), "RUN", fill=(255, 255, 255))
                # Component ID & human name
                draw.text((nx + 8, ny + 28), n.componentId[:22], fill=(71, 85, 105))
                if nh >= 72:
                    draw.text((nx + 8, ny + 44), n.label[:20], fill=(100, 116, 139))
                if n.faceplate:
                    draw.text((nx + 8, ny + nh - 16), f"FP: {n.faceplate.profileId.upper()}", fill=(14, 165, 233))
                # Canonical port dots (in, out, signal)
                draw.ellipse([(nx - 3, ny + nh * 0.62 - 3), (nx + 3, ny + nh * 0.62 + 3)], fill=(14, 165, 233), outline=(15, 23, 42))
                draw.ellipse([(nx + nw - 3, ny + nh * 0.62 - 3), (nx + nw + 3, ny + nh * 0.62 + 3)], fill=(14, 165, 233), outline=(15, 23, 42))
                draw.ellipse([(nx + nw * 0.5 - 3, ny - 3), (nx + nw * 0.5 + 3, ny + 3)], fill=(99, 102, 241), outline=(15, 23, 42))

        # Right-hand Faceplate Inspector Panel
        if fps:
            fp = fps[0]
            fx = width - 262
            fy = 58
            draw.rounded_rectangle([(fx + 3, fy + 3), (width - 11, height - 35)], radius=10, fill=(203, 213, 225))
            draw.rounded_rectangle([(fx, fy), (width - 14, height - 38)], radius=10, fill=(255, 255, 255), outline=(14, 165, 233), width=2)
            draw.rounded_rectangle([(fx + 2, fy + 2), (width - 16, fy + 30)], radius=8, fill=(15, 23, 42))
            draw.text((fx + 10, fy + 10), f"FACEPLATE: {fp.title[:22]}", fill=(56, 189, 248))
            cur_y = fy + 38
            for kpi in fp.kpis[:4]:
                if cur_y + 32 > height - 46:
                    break
                draw.rounded_rectangle([(fx + 10, cur_y), (width - 24, cur_y + 30)], radius=5, fill=(248, 250, 252), outline=(203, 213, 225))
                draw.text((fx + 16, cur_y + 9), f"{kpi.label[:15]} ({kpi.unit}) | {kpi.tagKey[:12]}", fill=(30, 41, 59))
                cur_y += 36
            cur_y += 6
            for slot in fp.slots[:6]:
                if cur_y + 30 > height - 46:
                    break
                btn_col = (16, 185, 129) if slot.style == "run" else ((220, 38, 38) if slot.style == "stop" else (37, 99, 235))
                draw.rounded_rectangle([(fx + 10, cur_y), (width - 24, cur_y + 28)], radius=6, fill=btn_col)
                draw.text((fx + 18, cur_y + 8), f"[{slot.kind.upper()}] {slot.label[:18]}", fill=(255, 255, 255))
                cur_y += 34

        # Bottom Piping Medium Legend Bar
        draw.rectangle([(0, height - 28), (width, height)], fill=(226, 232, 240))
        legend_items = [
            ("FLUID", (14, 165, 233)),
            ("ELECTRICAL", (217, 119, 6)),
            ("SIGNAL", (99, 102, 241)),
            ("THERMAL", (239, 68, 68)),
            ("MECHANICAL", (100, 116, 139)),
        ]
        lx = 16
        for lbl, col in legend_items:
            draw.rectangle([(lx, height - 18), (lx + 14, height - 10)], fill=col)
            draw.text((lx + 20, height - 20), lbl, fill=(30, 41, 59))
            lx += 116

        buf = io.BytesIO()
        img.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        slug = _slugify(name)
        return GeneratedAsset(
            kind="png",
            name=name,
            filename=f"{slug}-preview.png",
            mime_type="image/png",
            content_base64=b64,
            metadata={"width": width, "height": height, "nodes": len(blueprint.nodes), "faceplates": len(fps)},
        )
