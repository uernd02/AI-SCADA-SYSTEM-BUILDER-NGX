"""PURE DOMAIN CONTRACTS — Zero HTTP, DB, LLM, or framework I/O imports.

All layers (harness, router, orchestrator, graph, loop, swarm, tools, protocols, channels)
communicate exclusively through these typed Pydantic v2 models.
"""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
import re
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field, ConfigDict


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:12]}"


DEFAULT_THREAD_TITLES: frozenset[str] = frozenset(
    {
        "",
        "new conversation",
        "new chat",
        "new design thread",
        "untitled",
        "untitled chat",
    }
)

_TITLE_PREFIX_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^(?:hey|hi|hello|dear|bhai|bro|boss)\b[\s,!:;-]*", re.IGNORECASE),
    re.compile(r"^(?:please|kindly|pls|plz|doya\s+kore)\b[\s,!:;-]*", re.IGNORECASE),
    re.compile(
        r"^(?:can\s+you|could\s+you|would\s+you|will\s+you|i\s+want\s+you\s+to|"
        r"i\s+need\s+you\s+to|i\s+want\s+to|i\s+need\s+to|i\s+would\s+like\s+to|"
        r"i\s+need|i\s+want|we\s+need\s+to|we\s+need|we\s+want\s+to|we\s+want|"
        r"help\s+me\s+to|help\s+me|let'?s)\b[\s,!:;-]*",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:amader\s+jonno|amar\s+jonno|amader|amake|ekta|ekti|"
        r"আমাদের\s+জন্য|আমার\s+জন্য|একটা|একটি)\b[\s,!:;-]*",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:design|build|create|generate|make|draw|craft|draft|configure|"
        r"set\s+up|setup|prepare|develop|construct|render|show\s+me|give\s+me|add)\b[\s,!:;-]*",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:for\s+me|for\s+us|me|us|a|an|the|new|complete|full)\b[\s,!:;-]+",
        re.IGNORECASE,
    ),
)

_TITLE_SUFFIX_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"[\s,!:;-]+(?:please|pls|plz|thanks|thank\s+you|banao|baniye\s+dao|"
        r"banai\s+dao|toiri\s+koro|toiri\s+korun|design\s+koro|koro|korun|dao|din|"
        r"বানাও|বানিয়ে\s+দাও|তৈরি\s+করো|তৈরি\s+করুন)$",
        re.IGNORECASE,
    ),
)

_SCADA_CANONICAL_TOKENS: dict[str, str] = {
    "scada": "SCADA",
    "vfd": "VFD",
    "hmi": "HMI",
    "plc": "PLC",
    "rtu": "RTU",
    "pid": "PID",
    "p&id": "P&ID",
    "isa": "ISA",
    "isa-101": "ISA-101",
    "isa101": "ISA-101",
    "iec": "IEC",
    "ro": "RO",
    "3d": "3D",
    "2d": "2D",
    "glb": "GLB",
    "gltf": "glTF",
    "svg": "SVG",
    "png": "PNG",
    "cad": "CAD",
    "dof": "DOF",
    "6-dof": "6-DOF",
    "4-dof": "4-DOF",
    "abb": "ABB",
    "v20": "V20",
    "g120": "G120",
    "g120c": "G120C",
    "sinamics": "SINAMICS",
    "siemens": "Siemens",
    "schneider": "Schneider",
    "rockwell": "Rockwell",
    "delta": "Delta",
    "modbus": "Modbus",
    "opc-ua": "OPC-UA",
    "opcua": "OPC-UA",
    "mqtt": "MQTT",
    "kpi": "KPI",
    "ai": "AI",
    "hz": "Hz",
    "kw": "kW",
    "rpm": "RPM",
    "io": "I/O",
    "i/o": "I/O",
    "cobot": "Cobot",
}

_MINOR_TITLE_WORDS: frozenset[str] = frozenset(
    {"a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "per", "the", "to", "vs", "with"}
)

_ROUTE_FALLBACK_TITLES: dict[str, str] = {
    "vfd_device_faceplate": "VFD Device Faceplate",
    "robotics_3d_cad": "3D Robotics Workcell",
    "svg_symbol_craft": "ISA-101 SVG Symbol",
    "scada_plant_scene": "SCADA Plant Design",
    "plant_template": "SCADA Plant Template",
}


def is_placeholder_thread_title(title: str | None) -> bool:
    """Return True when a thread title is blank or still an auto-replaceable default."""
    return (title or "").strip().lower() in DEFAULT_THREAD_TITLES


def _smart_case_title_token(token: str, *, is_first: bool) -> str:
    if not token:
        return token
    if "[redacted]" in token.lower():
        return re.sub(r"\[redacted\]", "[redacted]", token, flags=re.IGNORECASE)
    lead = ""
    trail = ""
    core = token
    while core and core[0] in "([{\"'`":
        lead += core[0]
        core = core[1:]
    while core and core[-1] in ")]}\"'`,.;:!?":
        trail = core[-1] + trail
        core = core[:-1]
    if not core:
        return token

    low = core.lower()
    if low in _SCADA_CANONICAL_TOKENS:
        return f"{lead}{_SCADA_CANONICAL_TOKENS[low]}{trail}"
    if not is_first and low in _MINOR_TITLE_WORDS:
        return f"{lead}{low}{trail}"
    # Preserve tokens that already carry intentional uppercase/mixed casing (e.g., ACS580, PMP-101, PowerFlex)
    if any(ch.isupper() for ch in core):
        return f"{lead}{core}{trail}"
    if "-" in core and core.isascii():
        parts = core.split("-")
        formatted_parts = [
            _SCADA_CANONICAL_TOKENS.get(p.lower(), p.capitalize() if p.islower() else p)
            for p in parts
        ]
        return f"{lead}{'-'.join(formatted_parts)}{trail}"
    if core.isascii() and core.islower():
        return f"{lead}{core.capitalize()}{trail}"
    return f"{lead}{core}{trail}"


def generate_auto_thread_title(
    prompt: str,
    route_id: str | None = None,
    max_len: int = 56,
) -> str:
    """Derive a concise, secret-redacted, human-readable title from the user's first prompt.

    Pure domain helper (zero I/O): strips conversational English/Banglish filler prefixes,
    normalizes SCADA technical casing, and caps cleanly at `max_len` on word boundaries.
    """
    from .policies import redact_secrets

    effective_max = max(8, int(max_len))
    redacted = redact_secrets(prompt or "")
    text = re.sub(r"\s+", " ", redacted).strip()
    text = text.strip(" \t\r\n#*->\"'`")

    # Iteratively strip leading filler phrases while preserving non-empty remainder
    for _ in range(8):
        before = text
        for pat in _TITLE_PREFIX_PATTERNS:
            candidate = pat.sub("", text, count=1).strip()
            if candidate != text:
                text = candidate
                break
        if text == before or not text:
            break

    # Strip trailing conversational / Banglish request verbs
    for _ in range(4):
        before = text
        for pat in _TITLE_SUFFIX_PATTERNS:
            candidate = pat.sub("", text, count=1).strip()
            if candidate != text:
                text = candidate
                break
        if text == before or not text:
            break

    text = text.rstrip(" ,.;:!?-—/")

    if not text or text.lower() in DEFAULT_THREAD_TITLES:
        if route_id and route_id.strip():
            norm_route = route_id.strip().lower()
            fallback = _ROUTE_FALLBACK_TITLES.get(
                norm_route,
                " ".join(_smart_case_title_token(tok, is_first=(idx == 0)) for idx, tok in enumerate(norm_route.replace("-", "_").split("_")) if tok),
            )
            return fallback[:effective_max]
        return "New Conversation"

    tokens = text.split()
    formatted = " ".join(
        _smart_case_title_token(tok, is_first=(idx == 0))
        for idx, tok in enumerate(tokens)
    )

    if len(formatted) <= effective_max:
        return formatted

    cutoff = effective_max - 1
    clipped = formatted[:cutoff]
    if " " in clipped:
        word_safe = clipped.rsplit(" ", 1)[0].rstrip(" ,.;:!?-—/")
        if len(word_safe) >= max(4, cutoff // 2):
            clipped = word_safe
    clipped = clipped.rstrip(" ,.;:!?-—/")
    return f"{clipped}…"


class RiskLevel(str, Enum):
    READ = "read"
    DRAFT = "draft"
    MUTATE = "mutate"
    DESTRUCTIVE = "destructive"


class TaskStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    WAITING_APPROVAL = "waiting_approval"
    PREVIEW_READY = "preview_ready"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ActorContext(BaseModel):
    """Caller identity and IEC 62443 RBAC role propagated across every layer (fail-closed viewer default)."""

    model_config = ConfigDict(extra="ignore")

    actor: str = "anonymous"
    role: str = "viewer"
    is_admin: bool = False
    channel: str = "web_studio"
    project_id: str | None = None
    scene_id: str | None = None
    zone_id: str | None = None


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str
    name: str | None = None
    tool_call_id: str | None = None
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    timestamp: str = Field(default_factory=utc_now_iso)


class InboundEnvelope(BaseModel):
    """Normalized request from any channel (Web Studio, Telegram, WhatsApp, Messenger, A2A, MCP, OpenAI API)."""

    model_config = ConfigDict(extra="ignore")

    thread_id: str = Field(default_factory=lambda: new_id("thr"))
    task_id: str = Field(default_factory=lambda: new_id("tsk"))
    prompt: str
    actor: ActorContext = Field(default_factory=ActorContext)
    attachments: list[dict[str, Any]] = Field(default_factory=list)
    model_profile: str | None = None
    provider_override: str | None = None
    model_override: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = Field(default_factory=utc_now_iso)


class AgentEvent(BaseModel):
    """Real-time SSE/WebSocket event emitted during non-blocking task execution."""

    event_id: str = Field(default_factory=lambda: new_id("evt"))
    thread_id: str
    task_id: str
    kind: str  # task_started | routed | agent_step | tool_call | review | hill_climb | preview_ready | error | completed
    agent: str = "orchestrator"
    message: str
    data: dict[str, Any] = Field(default_factory=dict)
    timestamp: str = Field(default_factory=utc_now_iso)


# ---------------------------------------------------------------------------
# SCADA Design, Tag Binding & Faceplate Domain Contracts
# ---------------------------------------------------------------------------


class WriteGuardSpec(BaseModel):
    enabled: bool = True
    confirmRequired: bool = False
    min: float | None = None
    max: float | None = None
    valueType: str = "float32"
    allowedRoles: list[str] = Field(default_factory=lambda: ["operator", "engineer", "admin"])


class FaceplateKpiSpec(BaseModel):
    id: str
    label: str
    tagKey: str
    unit: str = ""
    dataType: str = "FLOAT32"
    scale: float = 1.0
    decimals: int = 1
    kind: str = "metric"


class FaceplateSlotSpec(BaseModel):
    slotId: str
    kind: Literal["command", "setpoint"] = "command"
    style: str = "run"
    label: str
    tagKey: str
    dataType: str = "UINT16"
    writeValue: str | float | int | bool | None = None
    writeMode: Literal["direct", "pulse", "setpoint"] = "direct"
    pulseMs: int = 500
    releaseValue: str | float | int | bool | None = None
    unit: str = ""
    min: float | None = None
    max: float | None = None
    rawMin: float | None = None
    rawMax: float | None = None
    useScaling: bool = False
    confirm: bool = False
    operatorVisible: bool = True
    operatorAccess: Literal["hidden", "readonly", "write"] = "write"


class FaceplateSpec(BaseModel):
    """Canonical faceplate aligned with Design Studio faceplateContracts.js."""

    profileId: str = "vfd"
    title: str = "Equipment Faceplate"
    nodeId: str | None = None
    deviceId: str | None = None
    deviceModel: str | None = None
    kpis: list[FaceplateKpiSpec] = Field(default_factory=list)
    slots: list[FaceplateSlotSpec] = Field(default_factory=list)
    notes: str = ""


class TagBindingSpec(BaseModel):
    bindingId: str = Field(default_factory=lambda: new_id("bnd"))
    nodeId: str
    roleKey: str = "value"
    tagKey: str
    partKey: str = "PART_BODY"
    behaviorType: str = "value_badge"
    config: dict[str, Any] = Field(default_factory=dict)
    writeGuard: WriteGuardSpec | None = None


class ProposedTagMapping(BaseModel):
    """Explicit proposal when a device catalog register is not yet configured in project comm."""

    deviceModel: str
    tagKey: str
    registerAddress: str
    functionCode: str = "holding"
    dataType: str = "UINT16"
    access: Literal["R", "W", "RW"] = "R"
    unit: str = ""
    scale: float = 1.0
    description: str = ""
    source: str = "device_knowledge_catalog"


class SceneNodeSpec(BaseModel):
    nodeId: str
    componentId: str
    deviceId: str | None = None
    layerId: str = "layer-main"
    label: str
    pos2d: dict[str, Any] = Field(default_factory=lambda: {"x": 120, "y": 160, "width": 148, "height": 122, "rotation": 0})
    transform3d: dict[str, Any] = Field(
        default_factory=lambda: {"position": [0.0, 0.0, 0.0], "rotation": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0]}
    )
    styleOverrides: dict[str, Any] = Field(default_factory=dict)
    faceplate: FaceplateSpec | None = None
    locked: bool = False


class SceneEdgeSpec(BaseModel):
    edgeId: str
    fromNodeId: str
    fromPortKey: str = "out"
    toNodeId: str
    toPortKey: str = "in"
    medium: str = "fluid"
    waypoints2d: list[list[float]] = Field(default_factory=list)
    waypoints3d: list[list[float]] = Field(default_factory=list)
    flowTagKey: str | None = None


class SceneBlueprint(BaseModel):
    name: str = "AI Generated SCADA Design"
    isaProfile: Literal["isa101_high_perf", "industrial_color"] = "isa101_high_perf"
    viewMode: Literal["2d", "3d", "split"] = "split"
    layers: list[dict[str, Any]] = Field(
        default_factory=lambda: [
            {"id": "layer-main", "layerKey": "main", "name": "Main Process", "elevationM": 0, "visible": True, "sortOrder": 0}
        ]
    )
    nodes: list[SceneNodeSpec] = Field(default_factory=list)
    edges: list[SceneEdgeSpec] = Field(default_factory=list)
    bindings: list[TagBindingSpec] = Field(default_factory=list)
    faceplates: list[FaceplateSpec] = Field(default_factory=list)
    logicRules: list[dict[str, Any]] = Field(default_factory=list)
    proposedTagMappings: list[ProposedTagMapping] = Field(default_factory=list)


class GeneratedAsset(BaseModel):
    """Generated 2D SVG, 3D/Robotics GLB, or PNG preview staged inside a PreviewBundle."""

    asset_id: str = Field(default_factory=lambda: new_id("ast"))
    kind: Literal["svg", "glb", "png", "json"]
    name: str
    filename: str
    mime_type: str
    component_slug: str | None = None
    content_text: str | None = None
    content_base64: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class VerificationIssue(BaseModel):
    severity: Literal["critical", "high", "medium", "low"]
    code: str
    message: str
    target: str | None = None
    suggested_fix: str | None = None


class QualityScorecard(BaseModel):
    """Hill-Climbing deterministic + reviewer quality score (0..100)."""

    total_score: float = Field(ge=0.0, le=100.0)
    breakdown: dict[str, float] = Field(default_factory=dict)
    issues: list[VerificationIssue] = Field(default_factory=list)
    iteration: int = 1
    passed: bool = False


class PreviewBundle(BaseModel):
    """Staged, non-destructive output ready for user Preview -> Apply / Save Library / Save Template / Download."""

    preview_id: str = Field(default_factory=lambda: new_id("prv"))
    thread_id: str
    task_id: str
    project_id: str | None = None
    scene_id: str | None = None
    title: str
    summary: str
    kind: Literal["scene_blueprint", "faceplate_update", "component_asset", "plant_template", "robotics_cell"] = "scene_blueprint"
    blueprint: SceneBlueprint = Field(default_factory=SceneBlueprint)
    assets: list[GeneratedAsset] = Field(default_factory=list)
    scorecard: QualityScorecard = Field(default_factory=lambda: QualityScorecard(total_score=0.0))
    hill_climb_history: list[dict[str, Any]] = Field(default_factory=list)
    status: Literal["staged", "applied", "saved_library", "saved_template", "discarded"] = "staged"
    created_at: str = Field(default_factory=utc_now_iso)
    updated_at: str = Field(default_factory=utc_now_iso)


class RouteDecision(BaseModel):
    route_id: str
    agents: list[str]
    skills: list[str]
    require_preview: bool = True
    hill_climb_target_score: float = 88.0
    confidence: float = 0.85
    reason: str = ""
