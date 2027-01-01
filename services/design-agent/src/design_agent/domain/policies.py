"""PURE DOMAIN POLICIES — Secret redaction, IEC 62443 RBAC, XML-allowlist SVG safety & write-guard checks.

Zero I/O, zero framework dependencies (Python stdlib xml.etree + re only).
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Iterable

from .contracts import ActorContext, FaceplateSpec, RiskLevel, VerificationIssue

READONLY_ROLES = frozenset({"viewer", "readonly", "read-only", "read_only", "guest"})
OPERATOR_ROLES = frozenset({"operator"})
ENGINEER_ROLES = frozenset({"engineer", "publisher"})
ADMIN_ROLES = frozenset({"admin", "administrator"})

RISK_ALLOWED_ROLES: dict[RiskLevel, frozenset[str]] = {
    RiskLevel.READ: READONLY_ROLES | OPERATOR_ROLES | ENGINEER_ROLES | ADMIN_ROLES,
    RiskLevel.DRAFT: OPERATOR_ROLES | ENGINEER_ROLES | ADMIN_ROLES,
    RiskLevel.MUTATE: ENGINEER_ROLES | ADMIN_ROLES,
    RiskLevel.DESTRUCTIVE: ADMIN_ROLES,
}

_SECRET_PATTERNS = [
    re.compile(r"\bsk-[A-Za-z0-9_*.-]{8,}"),
    re.compile(r"\bAIza[A-Za-z0-9_-]{12,}"),
    re.compile(r"\bAQ\.[A-Za-z0-9_.-]{16,}"),
    re.compile(r"\bgsk_[A-Za-z0-9_-]{12,}"),
    re.compile(r"\bBearer\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE),
    re.compile(r"\bx-goog-api-key\s*[:=]\s*(?!\[redacted\])[^\s,'\";]+", re.IGNORECASE),
    re.compile(r"\bx-api-key\s*[:=]\s*(?!\[redacted\])[^\s,'\";]+", re.IGNORECASE),
    re.compile(r"\bx-design-agent-bridge-token\s*[:=]\s*(?!\[redacted\])[^\s,'\";]+", re.IGNORECASE),
    re.compile(r"\b(api[_-]?key|secret|password|passwd|access[_-]?token|bridge[_-]?token)\s*[:=]\s*(?!\[redacted\])['\"]?[A-Za-z0-9._~+/=-]{6,}['\"]?", re.IGNORECASE),
]

_ALLOWED_SVG_TAGS = frozenset({
    "svg", "g", "defs", "title", "desc",
    "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan",
    "lineargradient", "radialgradient", "stop", "clippath",
})

_FORBIDDEN_SVG_DECL_RE = re.compile(r"<!\s*(DOCTYPE|ENTITY)\b", re.IGNORECASE)
_UNSAFE_URI_RE = re.compile(r"(javascript|vbscript|data|http|https|file)\s*:", re.IGNORECASE)
_URL_FUNC_RE = re.compile(r"url\s*\(\s*([^)]*)\)", re.IGNORECASE)
_LOCAL_FRAGMENT_RE = re.compile(r"^#[A-Za-z_][A-Za-z0-9_.:-]*$")
_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _has_unsafe_url_ref(value: str) -> bool:
    """Return True if value contains any url(...) that is not a strict local fragment `url(#id)`."""
    low = (value or "").lower()
    if "url(" not in low and "url (" not in low and not re.search(r"url\s*\(", low):
        return False
    matches = list(_URL_FUNC_RE.finditer(value))
    if not matches:
        return True  # malformed/unclosed url(
    for m in matches:
        target = m.group(1).strip().strip("'\"").strip()
        if not _LOCAL_FRAGMENT_RE.match(target):
            return True
    return False


def normalize_role(role: str | None) -> str:
    return (role or "viewer").strip().lower() or "viewer"


def is_valid_hex_color(value: str | None) -> bool:
    return bool(isinstance(value, str) and _HEX_COLOR_RE.match(value.strip()))


def is_role_authorized(actor: ActorContext, risk: RiskLevel) -> tuple[bool, str]:
    """Fail-closed IEC 62443 RBAC authorization check."""
    if actor.is_admin:
        return True, "authorized:admin"
    norm = normalize_role(actor.role)
    allowed = RISK_ALLOWED_ROLES.get(risk, ADMIN_ROLES)
    if norm in allowed:
        return True, f"authorized:{norm}"
    return False, f"IEC 62443 RBAC denied: role '{norm}' cannot execute '{risk.value}' action."


def redact_secrets(text: str, extra_secrets: Iterable[str] = ()) -> str:
    """Ensure raw API keys and tokens never leak into logs, traces, errors, or storage."""
    out = str(text or "")
    for secret in sorted({s.strip() for s in extra_secrets if s and len(s.strip()) >= 6}, key=len, reverse=True):
        out = out.replace(secret, "[redacted]")
    for pat in _SECRET_PATTERNS:
        if pat.groups >= 1:
            out = pat.sub(r"\1=[redacted]", out)
        else:
            out = pat.sub("[redacted]", out)
    return out


def _local_tag_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1].lower()
    return tag.lower()


def check_svg_safety(svg_markup: str) -> list[VerificationIssue]:
    """Strict XML-parser allowlist SVG security check (rejects XXE, XSS, scripts, event attrs, external URIs)."""
    issues: list[VerificationIssue] = []
    raw = (svg_markup or "").strip()
    if not raw or "<svg" not in raw.lower():
        issues.append(
            VerificationIssue(
                severity="critical",
                code="SVG_INVALID_ROOT",
                message="SVG markup must contain a valid <svg> root element.",
                suggested_fix="Wrap vector paths inside <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 90'>.",
            )
        )
        return issues

    if _FORBIDDEN_SVG_DECL_RE.search(raw):
        issues.append(
            VerificationIssue(
                severity="critical",
                code="SVG_UNSAFE_CONTENT",
                message="SVG contains forbidden DOCTYPE or ENTITY declaration.",
                suggested_fix="Remove <!DOCTYPE> and <!ENTITY> declarations from SVG.",
            )
        )
        return issues

    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        issues.append(
            VerificationIssue(
                severity="critical",
                code="SVG_MALFORMED_XML",
                message=f"SVG XML parse error: {exc}",
                suggested_fix="Emit strictly well-formed SVG XML.",
            )
        )
        return issues

    if _local_tag_name(root.tag) != "svg":
        issues.append(
            VerificationIssue(
                severity="critical",
                code="SVG_INVALID_ROOT",
                message=f"Root element must be <svg>, got <{_local_tag_name(root.tag)}>.",
                suggested_fix="Use <svg> as the root element.",
            )
        )
        return issues

    has_viewbox = any(_local_tag_name(k) == "viewbox" for k in root.attrib)
    if not has_viewbox:
        issues.append(
            VerificationIssue(
                severity="medium",
                code="SVG_MISSING_VIEWBOX",
                message="SVG is missing explicit viewBox attribute for responsive HMI scaling.",
                suggested_fix="Add viewBox='0 0 120 90' to the root <svg> tag.",
            )
        )

    for elem in root.iter():
        tag = _local_tag_name(elem.tag)
        if tag not in _ALLOWED_SVG_TAGS:
            issues.append(
                VerificationIssue(
                    severity="critical",
                    code="SVG_UNSAFE_CONTENT",
                    message=f"Disallowed SVG element <{tag}> detected.",
                    suggested_fix=f"Remove <{tag}>; only safe ISA-101 geometric/text SVG elements are allowed.",
                )
            )
            continue
        for attr_name, attr_val in elem.attrib.items():
            lname = _local_tag_name(attr_name)
            val = str(attr_val or "").strip()
            if lname.startswith("on"):
                issues.append(
                    VerificationIssue(
                        severity="critical",
                        code="SVG_UNSAFE_CONTENT",
                        message=f"Event handler attribute '{lname}' is forbidden in SVG.",
                        suggested_fix="Remove all inline on* event handler attributes.",
                    )
                )
            elif lname in {"href", "src"}:
                if not _LOCAL_FRAGMENT_RE.match(val):
                    issues.append(
                        VerificationIssue(
                            severity="critical",
                            code="SVG_UNSAFE_CONTENT",
                            message=f"External or URI '{lname}' attribute is forbidden in SVG.",
                            suggested_fix="Only internal fragment references (#id) are permitted.",
                        )
                    )
            elif lname == "style" and (
                "\\" in val
                or "url(" in val.lower()
                or "@import" in val.lower()
                or "expression(" in val.lower()
                or _has_unsafe_url_ref(val)
            ):
                issues.append(
                    VerificationIssue(
                        severity="critical",
                        code="SVG_UNSAFE_CONTENT",
                        message="Unsafe CSS directive or escape sequence inside SVG style attribute.",
                        suggested_fix="Use presentation attributes (fill, stroke) instead of CSS url()/@import/escapes.",
                    )
                )
            elif _has_unsafe_url_ref(val) or _UNSAFE_URI_RE.search(val):
                issues.append(
                    VerificationIssue(
                        severity="critical",
                        code="SVG_UNSAFE_CONTENT",
                        message=f"Unsafe URI or non-local url() reference in SVG attribute '{lname}'.",
                        suggested_fix="Only strict local fragment references url(#id) are permitted in SVG attributes.",
                    )
                )

    return issues


def validate_faceplate_safety(
    faceplate: FaceplateSpec,
    writable_tag_keys: set[str] | None = None,
) -> list[VerificationIssue]:
    """Verify faceplate complies with faceplateContracts.js and IEC 62443 write safety."""
    issues: list[VerificationIssue] = []
    if len(faceplate.kpis) > 4:
        issues.append(
            VerificationIssue(
                severity="medium",
                code="FACEPLATE_TOO_MANY_KPIS",
                message=f"Faceplate '{faceplate.title}' has {len(faceplate.kpis)} KPIs (max 4 per faceplateContracts.js).",
                target=faceplate.nodeId,
                suggested_fix="Keep at most 4 primary KPIs on the faceplate.",
            )
        )
    for slot in faceplate.slots:
        if not slot.tagKey or not slot.tagKey.strip():
            issues.append(
                VerificationIssue(
                    severity="critical",
                    code="FACEPLATE_SLOT_MISSING_TAG",
                    message=f"Faceplate slot '{slot.slotId}' has no bound tagKey.",
                    target=faceplate.nodeId,
                    suggested_fix="Bind slot to a verified writable tag from Device Catalog or project comm.",
                )
            )
            continue
        if writable_tag_keys is not None and slot.tagKey not in writable_tag_keys:
            issues.append(
                VerificationIssue(
                    severity="critical",
                    code="FACEPLATE_SLOT_NON_WRITABLE_TAG",
                    message=f"Faceplate write slot '{slot.slotId}' is bound to '{slot.tagKey}', which is not verified as writable.",
                    target=faceplate.nodeId,
                    suggested_fix="Bind write slot only to a register/tag with RW or W access.",
                )
            )
        if slot.kind == "setpoint":
            if slot.min is None or slot.max is None or slot.min >= slot.max:
                issues.append(
                    VerificationIssue(
                        severity="high",
                        code="FACEPLATE_SETPOINT_INVALID_BOUNDS",
                        message=f"Setpoint slot '{slot.slotId}' must define valid min < max engineering limits.",
                        target=faceplate.nodeId,
                        suggested_fix="Set safe engineering bounds (e.g., min=0, max=50 Hz for standard VFD).",
                    )
                )
        if slot.slotId.lower() in {"stop", "estop", "e_stop", "trip"} and not slot.confirm:
            issues.append(
                VerificationIssue(
                    severity="high",
                    code="FACEPLATE_STOP_CONFIRM_REQUIRED",
                    message=f"Safety-critical command slot '{slot.slotId}' should set confirm=True.",
                    target=faceplate.nodeId,
                    suggested_fix="Enable confirm=True on STOP/TRIP faceplate command slot.",
                )
            )
    return issues
