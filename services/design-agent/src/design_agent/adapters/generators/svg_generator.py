"""MERGE Design Library V2 2D SVG Industrial Symbol Generator & Strict XML-Allowlist Sanitizer.

Implements AssetGeneratorPort for kind='svg'. Generates exact 148x122 metallic front-elevation
vector symbols matching MERGE Design Library V2 (`v2Symbols.mjs` & `automationSymbols.mjs`):
  - Exact `viewBox="0 0 148 122"` drawing envelope (pipe centreline at `translate(74 82)`)
  - Multi-stop metallic `<linearGradient>` finishes (`steel`, `silver`, `chrome`, `paint`,
    `blue`, `brass`, `strip`, `panel`, `black`, `glass`, `lcd`)
  - Authentic industrial hardware geometry (bolts, flanges, pedestals, ribbed motors, DIN rails,
    heatsink fins, backlit LCD displays, pilot lamps, articulated robot arm & gripper)
  - Canonical Studio animation anchors (`id="part-casing"`, `id="part-rotor"`,
    `id="part-status-led"`, `id="part-liquid"`)
  - Canonical port markers (`data-port="in"` at `0,82`, `data-port="out"` at `148,82`,
    `data-port="signal"` at `74,0`)
"""

from __future__ import annotations

import base64
import re
import xml.etree.ElementTree as ET
from html import escape
from typing import Any

from ...domain.contracts import GeneratedAsset
from ...domain.policies import check_svg_safety, is_valid_hex_color

_FORBIDDEN_DECL_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b[^>]*>", re.IGNORECASE)
_ALLOWED_SVG_TAGS = frozenset({
    "svg", "g", "defs", "title", "desc",
    "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan",
    "lineargradient", "radialgradient", "stop", "clippath",
})
_UNSAFE_URI_RE = re.compile(r"(javascript|vbscript|data|http|https|file)\s*:", re.IGNORECASE)
_URL_FUNC_RE = re.compile(r"url\s*\(\s*([^)]*)\)", re.IGNORECASE)
_LOCAL_FRAGMENT_RE = re.compile(r"^#[A-Za-z_][A-Za-z0-9_.:-]*$")


def _has_unsafe_url_ref(value: str) -> bool:
    """Return True if value contains any url(...) that is not a strict local fragment `url(#id)`."""
    low = (value or "").lower()
    if "url(" not in low and not re.search(r"url\s*\(", low):
        return False
    matches = list(_URL_FUNC_RE.finditer(value))
    if not matches:
        return True
    for m in matches:
        target = m.group(1).strip().strip("'\"").strip()
        if not _LOCAL_FRAGMENT_RE.match(target):
            return True
    return False

# Exact Design Library V2 metallic 8-stop gradient palettes (aligned with v2Symbols.mjs & automationSymbols.mjs)
_V2_METALS: dict[str, tuple[bool, tuple[str, ...]]] = {
    # name -> (is_horizontal_axial, 8 hex colors)
    "steel": (False, ("363e47", "828d97", "f1f0dc", "c5c9c8", "a5adb1", "707980", "373f47", "65727d")),
    "silver": (True, ("434e59", "9daab0", "e3e7de", "b7c1c5", "8c99a2", "58646c", "38434a", "6f808c")),
    "chrome": (False, ("252d36", "59616b", "dee9ee", "fffff9", "8999a4", "3e4e59", "1d2c37", "8e9ba0")),
    "paint": (True, ("1c3444", "637c86", "9fb6bf", "62818d", "405e6c", "2b4553", "182f3c", "3b5661")),
    "blue": (False, ("0a283c", "29546b", "568ca4", "387490", "2a5a76", "16425f", "0c2739", "193e53")),
    "brass": (True, ("7a4017", "c58827", "fbd581", "e6a335", "cc851f", "9e5915", "77441b", "c28637")),
    "strip": (False, ("6f4211", "cc8527", "f3bb54", "f9af29", "d58819", "a86617", "754710", "c37a24")),
    "panel": (True, ("7f8b91", "c2c9c9", "e2e5de", "d3d8d4", "c3cbc9", "b0bbb8", "919c9f", "a2adae")),
    "black": (False, ("0a131a", "202932", "50575d", "30393e", "21272e", "151d25", "0a1219", "35434d")),
    "glass": (False, ("17262d", "293f47", "385764", "2b4149", "143440", "112d36", "13232b", "243743")),
    "lcd": (False, ("96c9d8", "89c1d1", "7db7c9", "74afc1", "6aa5b8", "629cb0", "5f99ad", "578fa3")),
}
_STOP_OFFSETS = (0, 0.09, 0.23, 0.34, 0.53, 0.70, 0.91, 1)


def _local_name(name: str) -> str:
    return name.rsplit("}", 1)[-1].lower() if "}" in name else name.lower()


def sanitize_svg(raw_svg: str) -> str:
    """Strict XML-allowlist SVG sanitizer removing disallowed elements, event attrs, and external URIs."""
    cleaned = _FORBIDDEN_DECL_RE.sub("", (raw_svg or "").strip())
    if not cleaned:
        return ""
    try:
        ET.register_namespace("", "http://www.w3.org/2000/svg")
        root = ET.fromstring(cleaned)
    except ET.ParseError:
        return ""

    if _local_name(root.tag) != "svg":
        return ""

    def _clean_elem(elem: ET.Element) -> None:
        for child in list(elem):
            if _local_name(child.tag) not in _ALLOWED_SVG_TAGS:
                elem.remove(child)
            else:
                _clean_elem(child)
        for attr_name in list(elem.attrib.keys()):
            lname = _local_name(attr_name)
            val = str(elem.attrib.get(attr_name, "")).strip()
            if lname.startswith("on"):
                del elem.attrib[attr_name]
            elif lname in {"href", "src"} and not _LOCAL_FRAGMENT_RE.match(val):
                del elem.attrib[attr_name]
            elif lname == "style" and (
                "\\" in val
                or "url(" in val.lower()
                or "@import" in val.lower()
                or "expression(" in val.lower()
                or _has_unsafe_url_ref(val)
            ):
                del elem.attrib[attr_name]
            elif _has_unsafe_url_ref(val) or _UNSAFE_URI_RE.search(val):
                del elem.attrib[attr_name]

    _clean_elem(root)
    if not any(_local_name(k) == "viewbox" for k in root.attrib):
        root.set("viewBox", "0 0 148 122")
    return ET.tostring(root, encoding="unicode")


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "symbol").lower()).strip("-")
    return slug or "symbol"


def _r(val: float) -> str:
    return f"{round(val, 2):g}"


def _build_metallic_defs(prefix: str, used: set[str]) -> str:
    parts: list[str] = []
    for key in sorted(used):
        if key not in _V2_METALS:
            continue
        is_axial, colors = _V2_METALS[key]
        coords = 'x1="0" y1="0" x2="1" y2="0"' if is_axial else 'x1="0" y1="0" x2="0" y2="1"'
        stops = "".join(
            f'<stop offset="{_STOP_OFFSETS[i]}" stop-color="#{colors[i]}"/>'
            for i in range(len(colors))
        )
        parts.append(f'<linearGradient id="{prefix}-{key}" {coords}>{stops}</linearGradient>')
    return "".join(parts)


class _V2Primitives:
    """Compact metallic front-elevation drawing primitives matching `v2Symbols.mjs`."""

    def __init__(self, prefix: str) -> None:
        self.prefix = prefix
        self.used: set[str] = set()

    def m(self, color: str) -> str:
        if color in _V2_METALS:
            self.used.add(color)
            return f"url(#{self.prefix}-{color})"
        return color

    def rect(self, x: float, y: float, w: float, h: float, c: str = "silver", rx: float = 0.0, elem_id: str = "") -> str:
        id_attr = f' id="{elem_id}"' if elem_id else ""
        rx_attr = f' rx="{_r(rx)}"' if rx else ""
        return f'<rect{id_attr} x="{_r(x)}" y="{_r(y)}" width="{_r(w)}" height="{_r(h)}"{rx_attr} fill="{self.m(c)}"/>'

    def disc(self, cx: float, cy: float, r: float, c: str = "steel", elem_id: str = "") -> str:
        id_attr = f' id="{elem_id}"' if elem_id else ""
        return f'<circle{id_attr} cx="{_r(cx)}" cy="{_r(cy)}" r="{_r(r)}" fill="{self.m(c)}"/>'

    def ring(self, cx: float, cy: float, r: float, c: str, w: float = 1.0) -> str:
        return f'<circle cx="{_r(cx)}" cy="{_r(cy)}" r="{_r(r)}" stroke="{self.m(c)}" stroke-width="{_r(w)}" fill="none"/>'

    def line(self, d: str, w: float = 0.8, c: str = "#34444e") -> str:
        return f'<path d="{d}" stroke="{self.m(c)}" fill="none" stroke-width="{_r(w)}" stroke-linejoin="round"/>'

    def path(self, d: str, c: str) -> str:
        return f'<path d="{d}" fill="{self.m(c)}"/>'

    def bolt(self, x: float, y: float, s: float = 1.0) -> str:
        return (
            f'<g transform="translate({_r(x)} {_r(y)}) scale({_r(s)})">'
            + self.disc(0.2, 0.4, 1.5, "#263039")
            + self.path("M-1.4 0l.7-1.2H.7L1.4 0 .7 1.2H-.7Z", "chrome")
            + self.disc(0, 0, 0.55, "#596569")
            + "</g>"
        )

    def studs(self, cx: float, cy: float, r: float, n: int = 8, s: float = 0.8) -> str:
        items = "".join(
            f'<g transform="rotate({_r(360.0 * i / n)} 0 0)">{self.bolt(0, -r, s)}</g>'
            for i in range(n)
        )
        return f'<g transform="translate({_r(cx)} {_r(cy)})">{items}</g>'

    def bed(self, w: float = 112.0) -> str:
        return (
            self.rect(-w / 2 - 2, 23, w + 4, 8, "#101b22", 0.6)
            + self.rect(-w / 2, 23, w, 6.5, "paint")
            + self.rect(-w / 2, 23, w, 1.6, "steel")
            + self.rect(-w / 2, 28.5, w, 1.1, "#74848b")
            + self.bolt(-w / 2 + 5, 26.2, 0.9)
            + self.bolt(w / 2 - 5, 26.2, 0.9)
        )

    def pedestal(self, x: float, w: float = 9.0) -> str:
        return self.rect(x, 4, w, 20, "paint") + self.rect(x - 2, 20, w + 4, 3, "steel") + self.bolt(x + w / 2, 18, 0.75)

    def collar(self, x: float, y: float, h: float = 28.0) -> str:
        bolts = "".join(
            self.rect(-5.5, -h / 2 + 2.5 + i * (h - 6) / 3.0, 11, 1.3, "chrome")
            for i in range(4)
        )
        return (
            f'<g transform="translate({_r(x)} {_r(y)})">'
            + self.rect(-4.2, -h / 2, 8.4, h, "black", 0.5)
            + self.rect(-3.8, -h / 2, 3.3, h, "steel", 0.4)
            + self.rect(0.5, -h / 2, 3.3, h, "steel", 0.4)
            + bolts
            + "</g>"
        )

    def louvre(self, x: float, y: float, w: float, n: int, pitch: float = 2.7) -> str:
        return "".join(
            self.rect(x, y + i * pitch, w, 1.4, "black", 0.4) + self.rect(x, y + i * pitch + 1.3, w, 0.35, "#edf0ea")
            for i in range(n)
        )

    def pulley(self, cx: float, cy: float, r: float) -> str:
        return (
            self.disc(cx, cy, r, "black")
            + self.disc(cx, cy, r - 0.8, "silver")
            + self.ring(cx, cy, r * 0.7, "#64717b", 0.65)
            + self.disc(cx, cy, r * 0.52, "paint")
            + self.disc(cx, cy, r * 0.25, "chrome")
        )

    def status_led(self, cx: float, cy: float, r: float = 2.4, color: str = "#10b981") -> str:
        return (
            self.disc(cx, cy, r + 0.9, "black")
            + self.disc(cx, cy, r, color, elem_id="part-status-led")
            + self.disc(cx - r * 0.3, cy - r * 0.35, r * 0.35, "#d1fae5")
        )

    def gauge(self, cx: float, cy: float, s: float = 0.85) -> str:
        return (
            f'<g transform="translate({_r(cx)} {_r(cy)}) scale({_r(s)})">'
            + self.rect(-2.2, 6, 4.4, 7, "brass")
            + self.disc(0, 0, 9.6, "black")
            + self.disc(0, 0, 8.9, "chrome")
            + self.disc(0, 0, 7.5, "#dedfd5")
            + self.line("M-2 2L4-4.5", 1.0, "#a34730")
            + self.disc(0, 0, 1.1, "#27333b")
            + "</g>"
        )

    def din_rail(self, w: float = 126.0, y: float = -24.0) -> str:
        slots = "".join(self.rect(-w / 2 + 8 + i * 18, y + 3.8, 9, 2.8, "#1d252c", 1.0) for i in range(6))
        return self.rect(-w / 2, y, w, 10.5, "steel", 1.0) + self.rect(-w / 2 + 2, y + 2, w - 4, 6.5, "silver", 0.5) + slots

    def lcd_panel(self, x: float, y: float, w: float, h: float, readout: str) -> str:
        return (
            self.rect(x, y, w, h, "#4c5961", 1.2)
            + self.rect(x + 1, y + 1, w - 2, h - 2, "black", 0.8)
            + self.rect(x + 2.5, y + 2.5, w - 5, h - 5, "lcd", 0.5)
            + f'<text x="{_r(x + w / 2)}" y="{_r(y + h * 0.68)}" text-anchor="middle" fill="#0c2739" font-family="monospace" font-size="6.8" font-weight="700">{escape(readout)}</text>'
        )


class SvgAssetGenerator:
    kind = "svg"

    async def generate(self, spec: dict[str, Any]) -> GeneratedAsset:
        name = str(spec.get("name") or "Industrial Equipment").strip()
        role = str(spec.get("isa_role") or spec.get("category") or "generic").strip().lower()
        custom_svg = spec.get("svg_markup")
        raw_accent = str(spec.get("accent_color") or "#0EA5E9").strip()
        accent = raw_accent if is_valid_hex_color(raw_accent) else "#0EA5E9"
        raw_label = str(spec.get("label") or name)[:22]

        if isinstance(custom_svg, str) and "<svg" in custom_svg.lower():
            svg = sanitize_svg(custom_svg)
        else:
            svg = self._synthesize_isa101_svg(role=role, label=raw_label, accent=accent)

        svg = sanitize_svg(svg)
        issues = check_svg_safety(svg)
        if any(i.severity == "critical" for i in issues):
            svg = sanitize_svg(self._synthesize_isa101_svg(role="generic", label=raw_label, accent="#0EA5E9"))
            fallback_issues = check_svg_safety(svg)
            if any(i.severity == "critical" for i in fallback_issues):
                raise ValueError("Failed to generate safe SVG asset.")

        parts = [
            anchor
            for anchor in ("part-casing", "part-rotor", "part-status-led", "part-liquid")
            if f'id="{anchor}"' in svg
        ]
        slug = _slugify(name)
        b64 = base64.b64encode(svg.encode("utf-8")).decode("ascii")
        return GeneratedAsset(
            kind="svg",
            name=name,
            filename=f"{slug}.svg",
            mime_type="image/svg+xml",
            component_slug=slug,
            content_text=svg,
            content_base64=b64,
            metadata={
                "isa_role": role,
                "format": "design_library_v2",
                "viewBox": "0 0 148 122",
                "width": 148,
                "height": 122,
                "ports": ["in", "out", "signal"],
                "parts": parts,
            },
        )

    def _synthesize_isa101_svg(self, *, role: str, label: str, accent: str) -> str:
        safe_accent = accent if is_valid_hex_color(accent) else "#0EA5E9"
        safe_label = escape(str(label or "Symbol")[:22], quote=True)
        prefix = f"v2-{_slugify(role)[:12]}"
        p = _V2Primitives(prefix)

        if any(k in role for k in ("vfd", "drive", "inverter")):
            # DIN rail VFD with side heatsink fins, LCD keypad, pilot LEDs, screw terminals
            fins = "".join(
                p.rect(-39, -62 + j * 3.8, 12, 2.0, "steel") + p.rect(27, -62 + j * 3.8, 12, 2.0, "steel")
                for j in range(20)
            )
            keys = "".join(
                p.rect(-15 + j * 8, -32 + i * 7, 6, 5.2, "steel", 0.9)
                for i in range(3)
                for j in range(4)
            )
            terms = "".join(p.rect(-20 + i * 8.5, 14, 5.5, 7, "chrome", 0.5) for i in range(5))
            body = (
                p.din_rail(128, -26)
                + p.bed(84)
                + p.rect(-34, -65, 68, 87, "black", 2.0)
                + fins
                + p.rect(-27, -68, 54, 85, "paint", 2.0)
                + p.rect(-24, -65, 48, 56, "panel", 1.2)
                + p.lcd_panel(-18, -59, 36, 17, "50.0 Hz")
                + keys
                + p.status_led(-18, -37, 2.3, "#10b981")
                + p.disc(18, -37, 2.1, "#983c2c")
                + '<g id="part-rotor">' + p.pulley(0, -1, 7.5) + "</g>"
                + p.louvre(-18, 6, 36, 3, 2.4)
                + terms
                + p.bolt(-21, -62, 0.75)
                + p.bolt(21, -62, 0.75)
            )
        elif any(k in role for k in ("robot", "arm", "cobot")):
            # Bolted pedestal, turret, articulated shoulder/elbow/wrist joints, parallel gripper
            body = (
                p.bed(86)
                + p.rect(-30, 8, 60, 15, "paint", 2.0)
                + p.rect(-24, 0, 48, 8, "strip", 1.0)
                + p.path("M-18 1L-32 -37L-11 -44 9 -10 17 0Z", "brass")
                + p.path("M-23 -50L20 -67 31 -48 -13 -28Z", "strip")
                + p.path("M18 -58L36 -57 52 -32 39 -21 22 -36Z", "brass")
                + p.line("M-28 14C-48 -12 -52 -52 -20 -56S26 -78 36 -60L47 -36", 2.8, "#1c262c")
                + p.pulley(-4, -4, 12.5)
                + p.studs(-4, -4, 10.5, 8, 0.62)
                + p.pulley(-22, -40, 12.0)
                + p.studs(-22, -40, 10.0, 8, 0.62)
                + '<g id="part-rotor">'
                + p.pulley(26, -56, 10.5)
                + p.studs(26, -56, 8.5, 6, 0.58)
                + "</g>"
                + p.rect(34, -33, 20, 11, "paint", 1.2)
                + p.rect(32, -22, 24, 4.5, "chrome", 0.6)
                + p.rect(34, -18, 4, 13, "silver", 0.5)
                + p.rect(50, -18, 4, 13, "silver", 0.5)
                + p.bolt(36, -18, 0.7)
                + p.bolt(52, -18, 0.7)
                + p.status_led(0, 15, 2.5, "#10b981")
            )
        elif "pump" in role:
            # Centrifugal pump skid: foundation, ribbed blue TEFC motor, flange collar, bolted volute & 8-blade impeller
            ribs = "".join(p.rect(10, -19 + i * 3.3, 33, 1.7, "blue", 0.4) for i in range(8))
            blades = "".join(
                f'<g transform="rotate({i * 45} -18 -3)">{p.path("M-19 -9 Q-29 -12 -24 -19 Q-26 -14 -16 -10Z", "silver")}</g>'
                for i in range(8)
            )
            body = (
                p.bed(120)
                + p.rect(-42, 14, 34, 9, "paint")
                + p.rect(8, 9, 40, 14, "paint")
                + p.rect(7, -22, 44, 31, "blue", 5.0)
                + p.rect(45, -22, 11, 31, "blue", 2.5)
                + ribs
                + p.louvre(48, -17, 6, 7, 2.8)
                + p.rect(18, -29, 18, 9, "paint", 1.0)
                + p.rect(17, -30, 20, 2.2, "steel")
                + p.rect(-72, -8.5, 58, 17, "steel")
                + p.collar(-52, 0, 28)
                + p.rect(-34, -55, 18, 48, "paint")
                + p.rect(-38, -57, 26, 4, "steel")
                + p.rect(-38, -52, 26, 4, "steel")
                + p.disc(-18, -3, 26, "paint")
                + p.disc(-18, -3, 22, "blue")
                + p.ring(-18, -3, 18.5, "chrome", 1.4)
                + p.studs(-18, -3, 23, 12, 0.72)
                + p.disc(-18, -3, 17.5, "glass")
                + f'<g id="part-rotor">{blades}</g>'
                + p.disc(-18, -3, 7.5, "chrome")
                + p.bolt(-18, -3, 1.7)
                + p.status_led(27, -25, 2.2, "#10b981")
            )
        elif any(k in role for k in ("tank", "vessel", "boiler", "mixer")):
            # Flanged vertical vessel with sight glass liquid column, graduations, access ladder, pressure gauge
            rungs = "".join(p.rect(-47, -50 + i * 6, 10, 1.1, "steel") for i in range(12))
            ticks = "".join(p.rect(20, -36 + i * 3, 4 if i % 3 == 0 else 2, 0.7, "#e1e1dc") for i in range(14))
            body = (
                p.bed(108)
                + p.pedestal(-38)
                + p.pedestal(29)
                + p.rect(-72, -6, 144, 12, "steel")
                + p.rect(-31, -58, 62, 79, "silver", 12.0)
                + p.rect(-32, -46, 64, 2.4, "steel")
                + p.rect(-32, 8, 64, 2.4, "steel")
                + p.rect(-9, -64, 18, 7, "silver")
                + p.rect(-13, -66, 26, 3, "steel")
                + p.bolt(-8, -64.5, 0.65)
                + p.bolt(8, -64.5, 0.65)
                + p.disc(-10, -14, 15, "paint")
                + p.disc(-10, -14, 13, "silver")
                + p.studs(-10, -14, 12, 10, 0.68)
                + p.rect(11, -39, 9, 44, "black", 0.6)
                + p.rect(12, -26, 7, 30, safe_accent, 0.4, elem_id="part-liquid")
                + ticks
                + p.rect(9, -42, 13, 3, "chrome")
                + p.rect(9, 4, 13, 3, "chrome")
                + p.rect(-48, -52, 1.8, 72, "silver")
                + p.rect(-38, -52, 1.8, 72, "silver")
                + rungs
                + p.gauge(22, -56, 0.75)
                + '<g id="part-rotor">' + p.disc(-10, -14, 3.2, "chrome") + "</g>"
                + p.status_led(-10, -45, 2.2, "#10b981")
            )
        elif "valve" in role:
            # Trunk pipe, flanged valve body, bonnet, brass stem, pneumatic actuator & handwheel
            body = (
                p.rect(-72, -8.5, 144, 17, "steel")
                + p.collar(-45, 0, 28)
                + p.collar(45, 0, 28)
                + p.disc(0, 0, 20.5, "silver")
                + p.disc(0, 0, 16.5, "steel")
                + p.studs(0, 0, 17.5, 12, 0.78)
                + p.rect(-7, -36, 14, 20, "paint")
                + p.rect(-12, -23, 24, 5, "steel")
                + p.rect(-4, -29, 8, 6, "brass")
                + p.rect(-36, -58, 64, 23, "steel", 5.0)
                + p.rect(-15, -66, 26, 9, "silver", 1.2)
                + '<g id="part-rotor">'
                + p.ring(28, -46, 17, "#28363f", 3.0)
                + p.disc(28, -46, 4.5, "brass")
                + "</g>"
                + p.status_led(-22, -47, 2.4, "#10b981")
            )
        elif any(k in role for k in ("conveyor", "belt", "crane", "gantry")):
            rollers = "".join(p.pulley(-52 + i * 10.4, 2.0, 4.3) for i in range(11))
            body = (
                p.bed(116)
                + p.pedestal(-46, 8)
                + p.pedestal(38, 8)
                + p.rect(-62, -6, 124, 16, "black", 6.0)
                + p.rect(-60, -4.5, 120, 13, "paint", 5.0)
                + f'<g id="part-rotor">{rollers}</g>'
                + p.rect(-58, -5, 116, 1.8, "steel")
                + p.rect(-42, -32, 34, 26, "brass", 1.0)
                + p.rect(10, -32, 34, 26, "brass", 1.0)
                + p.status_led(0, -16, 2.3, "#10b981")
            )
        elif any(k in role for k in ("meter", "transmitter", "sensor")):
            body = (
                p.rect(-72, -8.5, 144, 17, "steel")
                + p.collar(-42, 0, 28)
                + p.collar(42, 0, 28)
                + p.rect(-28, -12, 56, 24, "steel", 3.0)
                + p.rect(-7, -36, 14, 24, "silver")
                + p.disc(0, -48, 15, "paint")
                + p.ring(0, -48, 13.5, "chrome", 1.1)
                + p.disc(0, -48, 11.5, "glass")
                + p.lcd_panel(-11, -54, 22, 11, "124.5")
                + p.gauge(30, -38, 0.8)
                + '<g id="part-rotor">' + p.disc(0, 0, 6.5, "chrome") + "</g>"
                + p.status_led(-18, -48, 2.2, "#10b981")
            )
        else:
            # Generic industrial control cabinet / HMI / PLC metallic front elevation
            body = (
                p.bed(92)
                + p.rect(-40, -64, 80, 88, "panel", 2.0)
                + p.rect(-37, -61, 74, 82, "paint", 1.4)
                + p.lcd_panel(-28, -54, 56, 22, "SCADA OK")
                + p.status_led(-22, -23, 2.6, "#10b981")
                + p.disc(-11, -23, 2.2, "#c2963a")
                + p.disc(0, -23, 2.2, "#983c2c")
                + '<g id="part-rotor">' + p.pulley(20, -20, 7.0) + "</g>"
                + p.rect(-28, -11, 36, 18, "black", 1.0)
                + p.rect(-26, -3, 32, 8, safe_accent, 0.5, elem_id="part-liquid")
                + p.louvre(-28, 10, 56, 3, 2.7)
                + p.bolt(-33, -57, 0.75)
                + p.bolt(33, -57, 0.75)
            )

        defs = _build_metallic_defs(prefix, p.used)
        # Canonical Design Library V2 ports in exact 148x122 coordinate space
        ports_svg = (
            f'<circle data-port="in" cx="0" cy="82" r="3.2" fill="{safe_accent}" stroke="#0f172a" stroke-width="0.9"/>'
            f'<circle data-port="out" cx="148" cy="82" r="3.2" fill="{safe_accent}" stroke="#0f172a" stroke-width="0.9"/>'
            '<circle data-port="signal" cx="74" cy="0" r="3.0" fill="#6366f1" stroke="#0f172a" stroke-width="0.9"/>'
        )
        return (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 148 122" width="148" height="122">'
            f"<defs>{defs}</defs>"
            '<g transform="translate(74 82)">'
            f'<g id="part-casing">{body}</g>'
            "</g>"
            f"{ports_svg}"
            f'<text x="74" y="119" text-anchor="middle" fill="#334155" font-family="sans-serif" font-size="7.5" font-weight="600">{safe_label}</text>'
            "</svg>"
        )
