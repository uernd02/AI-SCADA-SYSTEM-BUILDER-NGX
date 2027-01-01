"""Lead Architect Agent — Plans 1:1 MERGE Design Library V2 2D/3D SCADA Plants & Templates.

Queries real Design Library components (`component_search`) and matching plant templates
(`template_search` + `template_get`) from the MERGE SCADA bridge before synthesizing.
Every emitted node adheres strictly to the Design Library V2 contract:
  - Real `v6-*` and `ca-*` Design Library component IDs (ZERO fake `cmp-*` IDs)
  - Exact `148x122` 2D envelope (`>= 210px` horizontal & `>= 190px` vertical pitch)
  - Exact `align2dTo3dPosition` 3D coordinates (`x3 = (x2 + w/2 - 500)/40`, `z3 = (y2 + h/2 - 320)/40`)
  - Canonical ports (`in`, `out`, `signal`, `shaft`, `power_in`, `comm`, `io_out`)
  - Canonical mediums (`fluid`, `electrical`, `air`, `signal`, `thermal`, `mechanical`)
  - Rich 6-9 node industrial plant/workcell topologies with ISA-5.1 tags, `styleOverrides.v6`,
    semantic tag bindings (`liquid_fill`, `rotate_rpm`, `flow_animate`, `value_badge`, `color_state`),
    and IEC 62443 safe workcell faceplates.
"""

from __future__ import annotations

import math
import re
from typing import Any

from ..domain.contracts import (
    FaceplateKpiSpec,
    FaceplateSlotSpec,
    FaceplateSpec,
    ProposedTagMapping,
    SceneBlueprint,
    SceneEdgeSpec,
    SceneNodeSpec,
    TagBindingSpec,
    WriteGuardSpec,
)
from .base_agent import AgentContext, BaseSpecialistAgent

# Canonical Design Library V2 footprint & ISA-101 2-row pitch
V2_NODE_WIDTH = 148
V2_NODE_HEIGHT = 122
_ROW1_Y = 100
_ROW2_Y = 300  # 200px vertical pitch (>= 190px)
_COL_X_START = 80
_COL_X_PITCH = 220  # 220px horizontal pitch (>= 210px)

CANONICAL_PORTS = frozenset({"in", "out", "signal", "shaft", "power_in", "comm", "io_out"})
CANONICAL_MEDIUMS = frozenset({"fluid", "electrical", "air", "signal", "thermal", "mechanical"})

_PORT_ALIASES: dict[str, str] = {
    "inlet": "in",
    "infeed": "in",
    "input": "in",
    "suction": "in",
    "outlet": "out",
    "outfeed": "out",
    "output": "out",
    "discharge": "out",
    "power": "power_in",
    "elec": "power_in",
    "electrical": "power_in",
    "sig": "signal",
    "telemetry": "signal",
    "comms": "comm",
    "modbus": "comm",
    "io": "io_out",
}

_MEDIUM_ALIASES: dict[str, str] = {
    "water": "fluid",
    "chilled_water": "fluid",
    "liquid": "fluid",
    "chemical": "fluid",
    "process": "fluid",
    "power": "electrical",
    "elec": "electrical",
    "hv": "electrical",
    "mv": "electrical",
    "steam": "thermal",
    "heat": "thermal",
    "hot_water": "thermal",
    "material": "mechanical",
    "belt": "mechanical",
    "conveyor": "mechanical",
    "compressed_air": "air",
    "pneumatic": "air",
    "hvac": "air",
    "comm": "signal",
    "control": "signal",
    "data": "signal",
}

# Fallback mapping for any legacy/synthetic componentId -> real MERGE Design Library V2 componentId
_LEGACY_TO_V2_ID: dict[str, str] = {
    "process-tank": "v6-tank-05",
    "storage-tank": "v6-tank-05",
    "tank": "v6-tank-05",
    "centrifugal-pump": "v6-pump-01",
    "pump": "v6-pump-01",
    "control-valve": "v6-valve-02",
    "isolation-valve": "v6-valve-01",
    "valve": "v6-valve-01",
    "flow-meter": "v6-meter-01",
    "meter": "v6-meter-01",
    "transmitter": "v6-transmitter-01",
    "pressure-transmitter": "v6-transmitter-01",
    "robot-6dof": "v6-robot-01",
    "robot": "v6-robot-01",
    "belt-conveyor": "v6-conveyor-01",
    "conveyor": "v6-conveyor-01",
    "crane": "v6-crane-01",
    "gantry": "v6-crane-01",
    "camera": "v6-camera-01",
    "vision": "v6-camera-01",
    "cabinet": "v6-cabinet-01",
    "steam-boiler": "v6-boiler-01",
    "boiler": "v6-boiler-01",
    "industrial-chiller": "v6-chiller-01",
    "chiller": "v6-chiller-01",
    "solar-array": "v6-solar-01",
    "solar": "v6-solar-01",
    "inverter": "v6-inverter-01",
    "switchgear": "v6-switchgear-01",
    "transformer": "v6-transformer-01",
    "battery": "v6-battery-01",
    "bess": "v6-battery-01",
    "compressor": "v6-compressor-01",
    "ahu": "v6-ahu-01",
    "mixer": "v6-mixer-01",
    "filter": "v6-filter-01",
    "vfd-drive": "ca-vfd-siemens-sinamics-v20",
    "vfd": "ca-vfd-siemens-sinamics-v20",
    "hmi": "ca-hmi-wecon-pi3070ig-c",
    "plc": "ca-plc-kinco-k615s-16dt",
    "generic-equipment": "v6-cabinet-01",
}

_V6_ID_RE = re.compile(r"^v6-([a-z]+)-(\d+)$", re.IGNORECASE)
_CA_ID_RE = re.compile(r"^ca-([a-z]+)-(.+)$", re.IGNORECASE)


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


def _first_label_token(label: Any, default: str = "EQ-101") -> str:
    tokens = str(label or "").strip().split()
    return tokens[0] if tokens else default


def align_2d_to_3d_position(
    x2: float,
    y2: float,
    w: float = V2_NODE_WIDTH,
    h: float = V2_NODE_HEIGHT,
    y3: float = 0.0,
) -> list[float]:
    """Exact Design Studio `align2dTo3dPosition` 2D -> 3D world synchronization."""
    sx2 = _safe_float(x2, 0.0)
    sy2 = _safe_float(y2, 0.0)
    sw = _safe_float(w, float(V2_NODE_WIDTH))
    sh = _safe_float(h, float(V2_NODE_HEIGHT))
    sy3 = _safe_float(y3, 0.0)
    x3 = round((sx2 + sw / 2.0 - 500.0) / 40.0, 4)
    z3 = round((sy2 + sh / 2.0 - 320.0) / 40.0, 4)
    return [x3, round(sy3, 4), z3]


def normalize_port(port: str | None, default: str = "out") -> str:
    raw = str(port or "").strip().lower()
    if raw in CANONICAL_PORTS:
        return raw
    return _PORT_ALIASES.get(raw, default)


def normalize_medium(medium: str | None, default: str = "fluid") -> str:
    raw = str(medium or "").strip().lower()
    if raw in CANONICAL_MEDIUMS:
        return raw
    return _MEDIUM_ALIASES.get(raw, default)


def is_real_v2_component_id(component_id: str | None) -> bool:
    cid = str(component_id or "").strip().lower()
    return bool(_V6_ID_RE.match(cid) or _CA_ID_RE.match(cid))


def parse_v2_kind_and_variant(component_id: str) -> tuple[str, int]:
    cid = str(component_id or "").strip().lower()
    m6 = _V6_ID_RE.match(cid)
    if m6:
        return m6.group(1), int(m6.group(2))
    mca = _CA_ID_RE.match(cid)
    if mca:
        return mca.group(1), 1
    return "cabinet", 1


def _extract_verified_asset_url(meta: dict[str, Any], *keys: str) -> str | None:
    """Return a real bridge-provided asset URL only; NEVER fabricate `/api/components/*` URLs."""
    for k in keys:
        val = meta.get(k)
        if isinstance(val, str):
            cleaned = val.strip()
            if cleaned and not cleaned.startswith("/api/components/"):
                return cleaned
    return None


def build_v2_style_overrides(
    component_id: str,
    *,
    area_id: str,
    asset_id: str,
    name: str,
    bridge_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    kind, variant = parse_v2_kind_and_variant(component_id)
    meta = bridge_meta if isinstance(bridge_meta, dict) else {}
    out: dict[str, Any] = {
        "v6": {
            "kind": kind,
            "variant": variant,
            "areaId": area_id,
            "assetId": asset_id,
            "name": name,
        }
    }
    asset2d_url = _extract_verified_asset_url(meta, "asset2dUrl", "asset_2d_url")
    asset3d_url = _extract_verified_asset_url(meta, "asset3dUrl", "asset_3d_url")
    if asset2d_url:
        out["asset2dUrl"] = asset2d_url
    if asset3d_url:
        out["asset3dUrl"] = asset3d_url
    return out


def _select_vfd_component_id(prompt: str) -> tuple[str, str]:
    low = (prompt or "").lower()
    if "abb" in low or "acs380" in low or "acs580" in low:
        return "ca-vfd-abb-acs380", "ABB ACS380 VFD"
    if "delta" in low or "vfd-l" in low or "vfd-e" in low:
        return "ca-vfd-delta-vfd-l", "Delta VFD-L Drive"
    return "ca-vfd-siemens-sinamics-v20", "Siemens SINAMICS V20 VFD"


def _index_bridge_components(resp: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Index real Design Library components returned by `component_search` by id, slug, and kind."""
    index: dict[str, dict[str, Any]] = {}
    if not isinstance(resp, dict) or not resp.get("ok"):
        return index
    raw_items = resp.get("components") or resp.get("items") or resp.get("data") or []
    if not isinstance(raw_items, list):
        return index
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("id") or item.get("slug") or "").strip()
        if not cid:
            continue
        index[cid.lower()] = item
        slug = str(item.get("slug") or "").strip().lower()
        if slug:
            index[slug] = item
    return index


def _resolve_component(
    preferred_id: str,
    bridge_index: dict[str, dict[str, Any]],
    *,
    fallback_kind: str = "cabinet",
) -> tuple[str, dict[str, Any] | None]:
    """Resolve to a verified real Design Library `v6-*` or `ca-*` ID (never `cmp-*`)."""
    raw = str(preferred_id or "").strip()
    low = raw.lower()

    # Exact match in live bridge catalog
    if low in bridge_index:
        item = bridge_index[low]
        resolved = str(item.get("id") or item.get("slug") or raw).strip()
        if is_real_v2_component_id(resolved):
            return resolved, item

    # Already a real V2 ID
    if is_real_v2_component_id(low):
        return low, bridge_index.get(low)

    # Map legacy / fake `cmp-*` / descriptive slug to real V2 ID
    cleaned = low.removeprefix("cmp-").replace("_", "-")
    mapped = _LEGACY_TO_V2_ID.get(cleaned)
    if not mapped:
        for key, target in _LEGACY_TO_V2_ID.items():
            if key in cleaned:
                mapped = target
                break
    if not mapped:
        mapped = _LEGACY_TO_V2_ID.get(fallback_kind.lower(), "v6-cabinet-01")

    # Prefer a live bridge component matching that kind if available
    if mapped.lower() in bridge_index:
        item = bridge_index[mapped.lower()]
        return str(item.get("id") or mapped).strip(), item

    kind, _ = parse_v2_kind_and_variant(mapped)
    for b_id, b_item in bridge_index.items():
        if b_id.startswith(f"v6-{kind}-") or b_id.startswith(f"ca-{kind}-"):
            return str(b_item.get("id") or b_id).strip(), b_item

    return mapped, None


def _detect_plant_domain(prompt: str) -> str:
    low = (prompt or "").lower()
    if any(k in low for k in ("robot", "robotic", "6-dof", "cobot", "palletiz", "workcell", "gantry", "conveyor")):
        return "robotics"
    if any(k in low for k in ("solar", "pv", "photovoltaic", "microgrid", "substation", "switchgear", "transformer", "bess")):
        return "solar_substation"
    if any(k in low for k in ("textile", "dyeing", "stenter", "finishing", "wet processing")):
        return "textile"
    if any(k in low for k in ("boiler", "steam", "thermal", "burner", "heater")):
        return "boiler"
    if any(k in low for k in ("chiller", "hvac", "cooling", "ahu", "compressed air")):
        return "chiller"
    return "pump_water"


def _infer_blueprint_title(prompt: str, domain: str) -> str:
    clean = re.sub(r"\s+", " ", (prompt or "").strip())
    if clean:
        short = clean[:64].rstrip(".,;:")
        if short:
            return short[0].upper() + short[1:]
    titles = {
        "robotics": "Automated 6-DOF Robotic Palletizing Workcell",
        "solar_substation": "Solar PV Yard & HV Substation Microgrid",
        "textile": "Textile Wet Processing & Utility SCADA Plant",
        "boiler": "Steam Boiler House & Feedwater Utility Station",
        "chiller": "Chilled Water & HVAC Utility Plant",
        "pump_water": "Water Treatment & VFD Booster Pump Station",
    }
    return titles.get(domain, "ISA-101 SCADA Plant Blueprint")


def _make_node(
    *,
    tag: str,
    component_id: str,
    name: str,
    area_id: str,
    layer_id: str,
    col: int,
    row: int,
    device_id: str,
    bridge_index: dict[str, dict[str, Any]],
) -> SceneNodeSpec:
    resolved_id, bridge_meta = _resolve_component(component_id, bridge_index)
    x2 = _COL_X_START + col * _COL_X_PITCH
    y2 = _ROW1_Y if row == 0 else _ROW2_Y
    pos2d = {
        "x": x2,
        "y": y2,
        "width": V2_NODE_WIDTH,
        "height": V2_NODE_HEIGHT,
        "rotation": 0,
    }
    pos3d = align_2d_to_3d_position(x2, y2, V2_NODE_WIDTH, V2_NODE_HEIGHT, 0.0)
    transform3d = {
        "position": pos3d,
        "rotation": [0.0, 0.0, 0.0],
        "scale": [1.0, 1.0, 1.0],
    }
    node_id = f"node_{tag.lower().replace('-', '_')}"
    return SceneNodeSpec(
        nodeId=node_id,
        componentId=resolved_id,
        deviceId=device_id,
        layerId=layer_id,
        label=f"{tag} · {name}",
        pos2d=pos2d,
        transform3d=transform3d,
        styleOverrides=build_v2_style_overrides(
            resolved_id,
            area_id=area_id,
            asset_id=tag,
            name=name,
            bridge_meta=bridge_meta,
        ),
    )


def _bindings_for_equipment(node_id: str, tag: str, component_id: str) -> list[TagBindingSpec]:
    """Generate authentic Design Studio semantic tag bindings matching the equipment class."""
    prefix = tag.upper().replace("-", "_")
    cid = component_id.lower()
    if "tank" in cid:
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="level",
                tagKey=f"{prefix}.LEVEL_PCT",
                partKey="part-liquid",
                behaviorType="liquid_fill",
                config={"min": 0, "max": 100, "unit": "%"},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="primary_pv",
                tagKey=f"{prefix}.LEVEL_PCT",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "%", "decimals": 1},
            ),
        ]
    if "pump" in cid:
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="rpm",
                tagKey=f"{prefix}.SPEED_RPM",
                partKey="part-rotor",
                behaviorType="rotate_rpm",
                config={"minRpm": 0, "maxRpm": 1500},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="run_status",
                tagKey=f"{prefix}.RUN_STATUS",
                partKey="part-status-led",
                behaviorType="color_state",
                config={"onColor": "#10b981", "offColor": "#64748b", "faultColor": "#ef4444"},
            ),
        ]
    if "meter" in cid or "conveyor" in cid:
        unit = "m3/h" if "meter" in cid else "m/s"
        suffix = "FLOW_M3H" if "meter" in cid else "BELT_SPEED_MPS"
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="flow",
                tagKey=f"{prefix}.{suffix}",
                partKey="part-rotor",
                behaviorType="flow_animate",
                config={"unit": unit},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="primary_pv",
                tagKey=f"{prefix}.{suffix}",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": unit, "decimals": 1},
            ),
        ]
    if "valve" in cid:
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="position",
                tagKey=f"{prefix}.POS_PCT",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "%", "decimals": 0},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="valve_state",
                tagKey=f"{prefix}.OPEN_STATUS",
                partKey="part-status-led",
                behaviorType="color_state",
                config={"onColor": "#0ea5e9", "offColor": "#64748b"},
            ),
        ]
    if "transmitter" in cid:
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="pressure",
                tagKey=f"{prefix}.PRESSURE_BAR",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "bar", "decimals": 2},
            ),
        ]
    if "robot" in cid or "crane" in cid:
        suffix = "CYCLE_RATE_CPM" if "robot" in cid else "LOAD_KG"
        unit = "cpm" if "robot" in cid else "kg"
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="motion",
                tagKey=f"{prefix}.AXIS_SPEED_RPM",
                partKey="part-rotor",
                behaviorType="rotate_rpm",
                config={"minRpm": 0, "maxRpm": 120},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="status",
                tagKey=f"{prefix}.CELL_STATUS",
                partKey="part-status-led",
                behaviorType="color_state",
                config={"onColor": "#10b981", "faultColor": "#ef4444"},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="primary_pv",
                tagKey=f"{prefix}.{suffix}",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": unit, "decimals": 1},
            ),
        ]
    if "vfd" in cid or "inverter" in cid:
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="frequency",
                tagKey=f"{prefix}.ACT_FREQ_HZ",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "Hz", "decimals": 1},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="drive_state",
                tagKey=f"{prefix}.RUN_STATUS",
                partKey="part-status-led",
                behaviorType="color_state",
                config={"onColor": "#10b981", "faultColor": "#ef4444"},
            ),
        ]
    if "boiler" in cid or "chiller" in cid:
        suffix = "STEAM_TEMP_C" if "boiler" in cid else "CHILLED_TEMP_C"
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="temperature",
                tagKey=f"{prefix}.{suffix}",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "C", "decimals": 1},
            ),
            TagBindingSpec(
                nodeId=node_id,
                roleKey="run_status",
                tagKey=f"{prefix}.RUN_STATUS",
                partKey="part-status-led",
                behaviorType="color_state",
                config={"onColor": "#10b981", "faultColor": "#ef4444"},
            ),
        ]
    if "solar" in cid or "transformer" in cid or "switchgear" in cid or "battery" in cid:
        suffix = "SOC_PCT" if "battery" in cid else "POWER_KW"
        unit = "%" if "battery" in cid else "kW"
        return [
            TagBindingSpec(
                nodeId=node_id,
                roleKey="electrical_pv",
                tagKey=f"{prefix}.{suffix}",
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": unit, "decimals": 1},
            ),
        ]
    return [
        TagBindingSpec(
            nodeId=node_id,
            roleKey="status",
            tagKey=f"{prefix}.ONLINE_STATUS",
            partKey="part-status-led",
            behaviorType="color_state",
            config={"onColor": "#10b981", "offColor": "#64748b"},
        ),
        TagBindingSpec(
            nodeId=node_id,
            roleKey="primary_pv",
            tagKey=f"{prefix}.HEARTBEAT",
            partKey="part-casing",
            behaviorType="value_badge",
            config={"decimals": 0},
        ),
    ]


def _build_robotics_cell_faceplate(
    robot_node: SceneNodeSpec,
    writable_tags: set[str],
) -> tuple[FaceplateSpec, list[TagBindingSpec], list[ProposedTagMapping]]:
    """Build an IEC 62443 safe Robotics Workcell Control Faceplate (Start/Stop/Reset/Speed)."""
    cmd_tag = "CELL_RB101.CMD_WORD"
    speed_tag = "CELL_RB101.SPEED_OVR_PCT"
    writable_tags.add(cmd_tag)
    writable_tags.add(speed_tag)

    kpis = [
        FaceplateKpiSpec(id="cycle_rate", label="Cycle Rate", tagKey="CELL_RB101.CYCLE_RATE_CPM", unit="cpm", dataType="FLOAT32", decimals=1),
        FaceplateKpiSpec(id="axis_speed", label="Speed Override", tagKey="CELL_RB101.ACT_SPEED_PCT", unit="%", dataType="FLOAT32", decimals=0),
        FaceplateKpiSpec(id="servo_current", label="Servo Bus Current", tagKey="CELL_RB101.SERVO_CURR_A", unit="A", dataType="FLOAT32", decimals=2),
        FaceplateKpiSpec(id="cell_fault", label="Cell Fault Code", tagKey="CELL_RB101.FAULT_CODE", unit="", dataType="UINT16", decimals=0),
    ]
    slots = [
        FaceplateSlotSpec(
            slotId="run",
            kind="command",
            style="run",
            label="START CELL",
            tagKey=cmd_tag,
            dataType="UINT16",
            writeValue=1,
            writeMode="direct",
            confirm=False,
            operatorVisible=True,
            operatorAccess="write",
        ),
        FaceplateSlotSpec(
            slotId="stop",
            kind="command",
            style="stop",
            label="STOP CELL",
            tagKey=cmd_tag,
            dataType="UINT16",
            writeValue=0,
            writeMode="direct",
            confirm=True,
            operatorVisible=True,
            operatorAccess="write",
        ),
        FaceplateSlotSpec(
            slotId="reset",
            kind="command",
            style="reset",
            label="FAULT RESET",
            tagKey=cmd_tag,
            dataType="UINT16",
            writeValue=2,
            writeMode="pulse",
            pulseMs=500,
            releaseValue=0,
            confirm=False,
            operatorVisible=True,
            operatorAccess="write",
        ),
        FaceplateSlotSpec(
            slotId="speed",
            kind="setpoint",
            style="setpoint",
            label="Cell Speed Override",
            tagKey=speed_tag,
            dataType="FLOAT32",
            writeMode="setpoint",
            unit="%",
            min=0.0,
            max=100.0,
            confirm=False,
            operatorVisible=True,
            operatorAccess="write",
        ),
    ]
    faceplate = FaceplateSpec(
        profileId="servo",
        title="6-DOF Robotic Workcell Control Faceplate",
        nodeId=robot_node.nodeId,
        deviceId=robot_node.deviceId,
        deviceModel="6-DOF Palletizing Cell Controller",
        kpis=kpis,
        slots=slots,
        notes="Workcell safety interlocks: STOP requires operator confirmation; RESET pulses 500ms; Speed Override bounded 0..100%.",
    )
    bindings = [
        TagBindingSpec(
            nodeId=robot_node.nodeId,
            roleKey="cell_command",
            tagKey=cmd_tag,
            partKey="part-status-led",
            behaviorType="write_command",
            config={"startValue": 1, "stopValue": 0, "resetValue": 2, "pulseMs": 500},
            writeGuard=WriteGuardSpec(
                enabled=True,
                confirmRequired=True,
                min=0.0,
                max=16.0,
                valueType="uint16",
                allowedRoles=["operator", "engineer", "admin"],
            ),
        ),
        TagBindingSpec(
            nodeId=robot_node.nodeId,
            roleKey="speed_setpoint",
            tagKey=speed_tag,
            partKey="part-rotor",
            behaviorType="write_command",
            config={"unit": "%"},
            writeGuard=WriteGuardSpec(
                enabled=True,
                confirmRequired=False,
                min=0.0,
                max=100.0,
                valueType="float32",
                allowedRoles=["operator", "engineer", "admin"],
            ),
        ),
    ]
    proposed = [
        ProposedTagMapping(
            deviceModel="6-DOF Palletizing Cell Controller",
            tagKey=cmd_tag,
            registerAddress="40200",
            functionCode="holding",
            dataType="UINT16",
            access="RW",
            description="Workcell Start/Stop/Reset command word",
            source="offline_fallback_catalog",
        ),
        ProposedTagMapping(
            deviceModel="6-DOF Palletizing Cell Controller",
            tagKey=speed_tag,
            registerAddress="40201",
            functionCode="holding",
            dataType="FLOAT32",
            access="RW",
            unit="%",
            description="Robot cell speed override setpoint (0..100%)",
            source="offline_fallback_catalog",
        ),
    ]
    return faceplate, bindings, proposed


def _synthesize_domain_topology(
    domain: str,
    prompt: str,
    bridge_index: dict[str, dict[str, Any]],
) -> tuple[
    list[dict[str, Any]],
    list[SceneNodeSpec],
    list[SceneEdgeSpec],
    list[TagBindingSpec],
]:
    """Build rich 8-9 node Design Library V2 topologies with zero overlaps and canonical edges."""
    vfd_cid, vfd_name = _select_vfd_component_id(prompt)

    # Tuple spec: (tag, component_id, display_name, col, row)
    # Edge spec:  (from_tag, from_port, to_tag, to_port, medium)
    if domain == "robotics":
        area_id = "Z05"
        layer = {"id": "zone-robotics-cell", "layerKey": "zone-robotics-cell", "name": "Z05 · Automated Robotics & Palletizing Workcell", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("CV-101", "v6-conveyor-01", "Infeed Belt Conveyor", 0, 0),
            ("VC-101", "v6-camera-01", "Vision Inspection Camera", 1, 0),
            ("RB-101", "v6-robot-01", "6-DOF Articulated Robot Arm", 2, 0),
            ("CR-101", "v6-crane-01", "Palletizing Gantry Crane", 3, 0),
            ("CV-102", "v6-conveyor-02", "Outfeed Dispatch Conveyor", 4, 0),
            ("VFD-201", vfd_cid, f"Conveyor {vfd_name}", 1, 1),
            ("CB-201", "v6-cabinet-01", "Cell Control Cabinet", 2, 1),
            ("HMI-201", "ca-hmi-wecon-pi3070ig-c", "Local Workcell HMI", 3, 1),
        ]
        edge_specs = [
            ("CV-101", "out", "VC-101", "in", "mechanical"),
            ("VC-101", "out", "RB-101", "in", "mechanical"),
            ("RB-101", "out", "CR-101", "in", "mechanical"),
            ("CR-101", "out", "CV-102", "in", "mechanical"),
            ("VFD-201", "out", "CV-101", "power_in", "electrical"),
            ("VFD-201", "out", "CV-102", "power_in", "electrical"),
            ("CB-201", "out", "RB-101", "power_in", "electrical"),
            ("VC-101", "signal", "CB-201", "signal", "signal"),
            ("HMI-201", "comm", "CB-201", "comm", "signal"),
            ("HMI-201", "comm", "VFD-201", "comm", "signal"),
        ]
    elif domain == "boiler":
        area_id = "Z02"
        layer = {"id": "zone-thermal-boiler", "layerKey": "zone-thermal-boiler", "name": "Z02 · Steam Boiler House & Feedwater Utility", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("TK-301", "v6-tank-05", "Deaerator Feedwater Tank", 0, 0),
            ("P-301", "v6-pump-01", "Boiler Feedwater Pump", 1, 0),
            ("BL-301", "v6-boiler-01", "Fire-Tube Steam Boiler", 2, 0),
            ("FT-301", "v6-meter-01", "Steam Mass Flow Meter", 3, 0),
            ("PT-301", "v6-transmitter-01", "Steam Header Pressure Tx", 4, 0),
            ("FV-301", "v6-valve-02", "Main Steam Control Valve", 5, 0),
            ("VFD-301", vfd_cid, f"Feed Pump {vfd_name}", 1, 1),
            ("PLC-301", "ca-plc-kinco-k615s-16dt", "Burner Management PLC", 2, 1),
            ("HMI-301", "ca-hmi-wecon-pi3070ig-c", "Boiler House Local HMI", 3, 1),
        ]
        edge_specs = [
            ("TK-301", "out", "P-301", "in", "fluid"),
            ("P-301", "out", "BL-301", "in", "fluid"),
            ("BL-301", "out", "FT-301", "in", "thermal"),
            ("FT-301", "out", "PT-301", "in", "thermal"),
            ("PT-301", "out", "FV-301", "in", "thermal"),
            ("VFD-301", "out", "P-301", "power_in", "electrical"),
            ("FT-301", "signal", "PLC-301", "signal", "signal"),
            ("PT-301", "signal", "PLC-301", "signal", "signal"),
            ("PLC-301", "io_out", "FV-301", "signal", "signal"),
            ("PLC-301", "io_out", "BL-301", "signal", "signal"),
            ("HMI-301", "comm", "PLC-301", "comm", "signal"),
            ("HMI-301", "comm", "VFD-301", "comm", "signal"),
        ]
    elif domain == "chiller":
        area_id = "Z06"
        layer = {"id": "zone-hvac-chiller", "layerKey": "zone-hvac-chiller", "name": "Z06 · Chilled Water & HVAC Utility Plant", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("TK-401", "v6-tank-05", "Chilled Water Buffer Tank", 0, 0),
            ("P-401", "v6-pump-01", "Primary Chilled Pump", 1, 0),
            ("CH-401", "v6-chiller-01", "Centrifugal Water Chiller", 2, 0),
            ("FT-401", "v6-meter-01", "Chilled Loop Flow Meter", 3, 0),
            ("FV-401", "v6-valve-02", "Bypass Modulating Valve", 4, 0),
            ("AHU-401", "v6-ahu-01", "Process Air Handling Unit", 5, 0),
            ("VFD-401", vfd_cid, f"Chilled Pump {vfd_name}", 1, 1),
            ("HMI-401", "ca-hmi-wecon-pi3070ig-c", "HVAC Control HMI", 3, 1),
        ]
        edge_specs = [
            ("TK-401", "out", "P-401", "in", "fluid"),
            ("P-401", "out", "CH-401", "in", "fluid"),
            ("CH-401", "out", "FT-401", "in", "thermal"),
            ("FT-401", "out", "FV-401", "in", "thermal"),
            ("FV-401", "out", "AHU-401", "in", "air"),
            ("VFD-401", "out", "P-401", "power_in", "electrical"),
            ("FT-401", "signal", "HMI-401", "signal", "signal"),
            ("CH-401", "signal", "HMI-401", "signal", "signal"),
            ("HMI-401", "io_out", "FV-401", "signal", "signal"),
            ("HMI-401", "comm", "VFD-401", "comm", "signal"),
        ]
    elif domain == "solar_substation":
        area_id = "Z07"
        layer = {"id": "zone-solar-substation", "layerKey": "zone-solar-substation", "name": "Z07 · Solar PV Yard & HV Substation Microgrid", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("PV-501", "v6-solar-01", "Solar PV Array North", 0, 0),
            ("INV-501", "v6-inverter-01", "Grid-Tie String Inverter", 1, 0),
            ("SWG-501", "v6-switchgear-01", "MV Feeder Switchgear", 2, 0),
            ("TR-501", "v6-transformer-01", "Step-Up Power Transformer", 3, 0),
            ("EM-501", "v6-meter-01", "Substation Power Meter", 4, 0),
            ("PV-502", "v6-solar-02", "Solar PV Array South", 0, 1),
            ("BESS-501", "v6-battery-01", "Battery Energy Storage BESS", 1, 1),
            ("CB-501", "v6-cabinet-01", "Substation RTU Cabinet", 2, 1),
            ("HMI-501", "ca-hmi-wecon-pi3070ig-c", "Microgrid SCADA HMI", 3, 1),
        ]
        edge_specs = [
            ("PV-501", "out", "INV-501", "in", "electrical"),
            ("PV-502", "out", "INV-501", "in", "electrical"),
            ("BESS-501", "out", "INV-501", "power_in", "electrical"),
            ("INV-501", "out", "SWG-501", "in", "electrical"),
            ("SWG-501", "out", "TR-501", "in", "electrical"),
            ("TR-501", "out", "EM-501", "in", "electrical"),
            ("INV-501", "signal", "CB-501", "signal", "signal"),
            ("BESS-501", "signal", "CB-501", "signal", "signal"),
            ("EM-501", "signal", "CB-501", "signal", "signal"),
            ("HMI-501", "comm", "CB-501", "comm", "signal"),
        ]
    elif domain == "textile":
        area_id = "Z03"
        layer = {"id": "zone-textile-dyeing", "layerKey": "zone-textile-dyeing", "name": "Z03 · Textile Wet Processing & Dyeing Utility", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("TK-601", "v6-tank-05", "RO Soft Water Tank", 0, 0),
            ("P-601", "v6-pump-01", "Dye Liquor Feed Pump", 1, 0),
            ("MX-601", "v6-mixer-01", "Chemical Dosing Agitator", 2, 0),
            ("BL-601", "v6-boiler-01", "Process Steam Boiler", 3, 0),
            ("FT-601", "v6-meter-01", "Process Liquor Flow Meter", 4, 0),
            ("FV-601", "v6-valve-02", "Dye Bath Control Valve", 5, 0),
            ("VFD-601", vfd_cid, f"Process {vfd_name}", 1, 1),
            ("PLC-601", "ca-plc-kinco-k615s-16dt", "Dyeing Hall Zone PLC", 2, 1),
            ("HMI-601", "ca-hmi-wecon-pi3070ig-c", "Dyeing Hall Operator HMI", 3, 1),
        ]
        edge_specs = [
            ("TK-601", "out", "P-601", "in", "fluid"),
            ("P-601", "out", "MX-601", "in", "fluid"),
            ("MX-601", "out", "FT-601", "in", "fluid"),
            ("BL-601", "out", "MX-601", "in", "thermal"),
            ("FT-601", "out", "FV-601", "in", "fluid"),
            ("VFD-601", "out", "P-601", "power_in", "electrical"),
            ("FT-601", "signal", "PLC-601", "signal", "signal"),
            ("PLC-601", "io_out", "FV-601", "signal", "signal"),
            ("HMI-601", "comm", "PLC-601", "comm", "signal"),
            ("HMI-601", "comm", "VFD-601", "comm", "signal"),
        ]
    else:
        # Default: Rich 9-node Pump / Water / VFD Booster Station
        area_id = "Z01"
        layer = {"id": "zone-water-station", "layerKey": "zone-water-station", "name": "Z01 · Water Treatment & VFD Booster Pump Station", "elevationM": 0, "visible": True, "sortOrder": 0}
        node_specs = [
            ("TK-101", "v6-tank-05", "Raw Water Storage Tank", 0, 0),
            ("XV-101", "v6-valve-01", "Suction Isolation Valve", 1, 0),
            ("P-101", "v6-pump-01", "Duty Centrifugal Pump", 2, 0),
            ("FT-101", "v6-meter-01", "Electromagnetic Flow Meter", 3, 0),
            ("PT-101", "v6-transmitter-01", "Discharge Pressure Tx", 4, 0),
            ("FV-101", "v6-valve-02", "Motorized Control Valve", 5, 0),
            ("VFD-101", vfd_cid, vfd_name, 1, 1),
            ("P-102", "v6-pump-02", "Standby Centrifugal Pump", 2, 1),
            ("HMI-101", "ca-hmi-wecon-pi3070ig-c", "Local Station HMI / PLC", 3, 1),
        ]
        edge_specs = [
            ("TK-101", "out", "XV-101", "in", "fluid"),
            ("XV-101", "out", "P-101", "in", "fluid"),
            ("XV-101", "out", "P-102", "in", "fluid"),
            ("P-101", "out", "FT-101", "in", "fluid"),
            ("P-102", "out", "FT-101", "in", "fluid"),
            ("FT-101", "out", "PT-101", "in", "fluid"),
            ("PT-101", "out", "FV-101", "in", "fluid"),
            ("VFD-101", "out", "P-101", "power_in", "electrical"),
            ("VFD-101", "out", "P-102", "power_in", "electrical"),
            ("FT-101", "signal", "HMI-101", "signal", "signal"),
            ("PT-101", "signal", "HMI-101", "signal", "signal"),
            ("HMI-101", "io_out", "FV-101", "signal", "signal"),
            ("HMI-101", "comm", "VFD-101", "comm", "signal"),
        ]

    nodes: list[SceneNodeSpec] = []
    bindings: list[TagBindingSpec] = []
    tag_to_node_id: dict[str, str] = {}

    for idx, (tag, cid, display_name, col, row) in enumerate(node_specs, start=1):
        node = _make_node(
            tag=tag,
            component_id=cid,
            name=display_name,
            area_id=area_id,
            layer_id=layer["id"],
            col=col,
            row=row,
            device_id=f"dev_{area_id.lower()}_{idx:02d}",
            bridge_index=bridge_index,
        )
        nodes.append(node)
        tag_to_node_id[tag] = node.nodeId
        bindings.extend(_bindings_for_equipment(node.nodeId, tag, node.componentId))

    edges: list[SceneEdgeSpec] = []
    for idx, (src_tag, src_port, dst_tag, dst_port, medium) in enumerate(edge_specs, start=1):
        src_id = tag_to_node_id.get(src_tag)
        dst_id = tag_to_node_id.get(dst_tag)
        if not src_id or not dst_id:
            continue
        edges.append(
            SceneEdgeSpec(
                edgeId=f"edge_{idx:02d}",
                fromNodeId=src_id,
                fromPortKey=normalize_port(src_port, "out"),
                toNodeId=dst_id,
                toPortKey=normalize_port(dst_port, "in"),
                medium=normalize_medium(medium, "fluid"),
            )
        )

    return [layer], nodes, edges, bindings


def _adapt_bridge_template(
    tpl_resp: dict[str, Any],
    bridge_index: dict[str, dict[str, Any]],
) -> tuple[str | None, list[dict[str, Any]], list[SceneNodeSpec], list[SceneEdgeSpec], list[TagBindingSpec]]:
    """Adapt a real MERGE Plant Template returned by `template_get` into our SceneBlueprint contracts."""
    if not isinstance(tpl_resp, dict) or not tpl_resp.get("ok"):
        return None, [], [], [], []
    tpl_root = tpl_resp.get("template") if isinstance(tpl_resp.get("template"), dict) else tpl_resp
    # Some endpoints nest `template.template.nodes`, others put `nodes` directly on `template`
    inner = tpl_root.get("template") if isinstance(tpl_root.get("template"), dict) else tpl_root
    raw_nodes = inner.get("nodes") if isinstance(inner.get("nodes"), list) else []
    raw_edges = inner.get("edges") if isinstance(inner.get("edges"), list) else []
    raw_layers = inner.get("layers") if isinstance(inner.get("layers"), list) else []
    if len(raw_nodes) < 4:
        return None, [], [], [], []

    tpl_name = str(tpl_root.get("name") or inner.get("name") or "").strip() or None
    layers = [
        {
            "id": str(l.get("id") or l.get("layerKey") or f"layer-{i + 1}"),
            "layerKey": str(l.get("layerKey") or l.get("id") or f"layer-{i + 1}"),
            "name": str(l.get("name") or f"Layer {i + 1}"),
            "elevationM": float(l.get("elevationM", 0) or 0),
            "visible": l.get("visible", True) is not False,
            "sortOrder": i,
        }
        for i, l in enumerate(raw_layers)
        if isinstance(l, dict)
    ] or [{"id": "layer-main", "layerKey": "main", "name": "Main Process", "elevationM": 0, "visible": True, "sortOrder": 0}]

    default_layer_id = layers[0]["id"]
    nodes: list[SceneNodeSpec] = []
    bindings: list[TagBindingSpec] = []
    id_map: dict[str, str] = {}

    for idx, rn in enumerate(raw_nodes[:16]):
        if not isinstance(rn, dict):
            continue
        orig_id = str(rn.get("id") or rn.get("nodeId") or f"node_{idx + 1}")
        comp_id, bridge_meta = _resolve_component(str(rn.get("componentId") or "v6-cabinet-01"), bridge_index)
        label = str(rn.get("label") or rn.get("tagPrefix") or f"EQ-{idx + 101}").strip() or f"EQ-{idx + 101}"
        col = idx % 5
        row = idx // 5
        raw_p2 = rn.get("pos2d") if isinstance(rn.get("pos2d"), dict) else {}
        x2 = _safe_float(raw_p2.get("x") if "x" in raw_p2 else rn.get("x"), float(_COL_X_START + col * _COL_X_PITCH))
        y2 = _safe_float(raw_p2.get("y") if "y" in raw_p2 else rn.get("y"), float(_ROW1_Y + row * 200))
        pos2d = {"x": round(x2, 1), "y": round(y2, 1), "width": V2_NODE_WIDTH, "height": V2_NODE_HEIGHT, "rotation": 0}
        pos3d = align_2d_to_3d_position(x2, y2, V2_NODE_WIDTH, V2_NODE_HEIGHT, 0.0)
        transform3d = {"position": pos3d, "rotation": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0]}

        raw_so = rn.get("styleOverrides") if isinstance(rn.get("styleOverrides"), dict) else {}
        v6_existing = raw_so.get("v6") if isinstance(raw_so.get("v6"), dict) else {}
        asset_id = str(v6_existing.get("assetId") or rn.get("tagPrefix") or _first_label_token(label, f"EQ-{idx + 101}")).strip() or f"EQ-{idx + 101}"
        area_id = str(v6_existing.get("areaId") or "Z01")
        display_name = str(v6_existing.get("name") or label)
        so = build_v2_style_overrides(
            comp_id,
            area_id=area_id,
            asset_id=asset_id,
            name=display_name,
            bridge_meta=bridge_meta,
        )
        node = SceneNodeSpec(
            nodeId=orig_id,
            componentId=comp_id,
            deviceId=rn.get("deviceId") or f"dev_tpl_{idx + 1:02d}",
            layerId=str(rn.get("layer") or rn.get("layerId") or default_layer_id),
            label=label,
            pos2d=pos2d,
            transform3d=transform3d,
            styleOverrides=so,
        )
        nodes.append(node)
        id_map[orig_id] = node.nodeId
        bindings.extend(_bindings_for_equipment(node.nodeId, asset_id, comp_id))

    edges: list[SceneEdgeSpec] = []
    valid_ids = {n.nodeId for n in nodes}
    for idx, re_item in enumerate(raw_edges, start=1):
        if not isinstance(re_item, dict):
            continue
        src = id_map.get(str(re_item.get("sourceNodeId") or re_item.get("fromNodeId") or ""))
        dst = id_map.get(str(re_item.get("targetNodeId") or re_item.get("toNodeId") or ""))
        if not src or not dst or src == dst or src not in valid_ids or dst not in valid_ids:
            continue
        edges.append(
            SceneEdgeSpec(
                edgeId=str(re_item.get("id") or re_item.get("edgeId") or f"edge_{idx:02d}"),
                fromNodeId=src,
                fromPortKey=normalize_port(re_item.get("sourcePortKey") or re_item.get("fromPortKey"), "out"),
                toNodeId=dst,
                toPortKey=normalize_port(re_item.get("targetPortKey") or re_item.get("toPortKey"), "in"),
                medium=normalize_medium(re_item.get("medium"), "fluid"),
            )
        )

    return tpl_name, layers, nodes, edges, bindings


class LeadArchitectAgent(BaseSpecialistAgent):
    name = "lead_architect"
    role_tier = "architect"
    description = "Plans 1:1 MERGE Design Library V2 2D/3D SCADA plants & templates with real v6-*/ca-* components, 148x122 envelopes, align2dTo3dPosition sync, and canonical piping."
    allowed_tools = (
        "component_search",
        "component_get",
        "template_search",
        "template_get",
        "design_get_scene",
        "catalog_search_devices",
    )

    async def _safe_invoke(self, ctx: AgentContext, tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
        if not ctx.tool_registry.has_tool(tool_name):
            return {"ok": False, "error": f"Tool '{tool_name}' not registered."}
        try:
            return await ctx.tool_registry.invoke(tool_name, args, ctx.harness_ctx.actor)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        domain = _detect_plant_domain(ctx.envelope.prompt)
        await ctx.emit(
            "agent_step",
            self.name,
            f"Querying MERGE Design Library V2 components & templates for '{domain}' topology...",
        )

        # 1. Discover REAL Design Library V2 components (all 209+ seeded v6/ca entries) & templates BEFORE synthesizing
        comp_resp = await self._safe_invoke(ctx, "component_search", {"query": "", "limit": 250})
        bridge_online = bool(isinstance(comp_resp, dict) and comp_resp.get("ok"))
        bridge_index = _index_bridge_components(comp_resp)

        tpl_query_map = {
            "robotics": "robotics",
            "boiler": "boiler",
            "chiller": "chiller",
            "solar_substation": "solar",
            "textile": "textile",
            "pump_water": "water",
        }
        tpl_search_resp = await self._safe_invoke(
            ctx,
            "template_search",
            {"query": tpl_query_map.get(domain, "water"), "limit": 10},
        )
        adapted_template_name: str | None = None
        adapted_layers: list[dict[str, Any]] = []
        adapted_nodes: list[SceneNodeSpec] = []
        adapted_edges: list[SceneEdgeSpec] = []
        adapted_bindings: list[TagBindingSpec] = []

        if isinstance(tpl_search_resp, dict) and tpl_search_resp.get("ok"):
            tpl_items = tpl_search_resp.get("templates") or tpl_search_resp.get("items") or tpl_search_resp.get("data") or []
            if isinstance(tpl_items, list) and tpl_items:
                first_tpl = tpl_items[0] if isinstance(tpl_items[0], dict) else None
                tpl_id = str((first_tpl or {}).get("id") or (first_tpl or {}).get("slug") or "").strip()
                if tpl_id:
                    tpl_detail = await self._safe_invoke(ctx, "template_get", {"id_or_slug": tpl_id})
                    (
                        adapted_template_name,
                        adapted_layers,
                        adapted_nodes,
                        adapted_edges,
                        adapted_bindings,
                    ) = _adapt_bridge_template(tpl_detail, bridge_index)

        # 2. Optionally consult LLM when online/configured (falls back cleanly when offline/mock)
        system_prompt = (
            "You are the Lead SCADA Architect for MERGE Design Builder AI. "
            "Follow MERGE Design Library V2 strictly: 148x122 pos2d envelopes, exact align2dTo3dPosition 3D coords, "
            "real v6-*/ca-* componentIds (NEVER cmp-*), canonical ports (in/out/signal/power_in/comm/io_out), "
            "canonical mediums (fluid/electrical/air/signal/thermal/mechanical), and rich 6-9 node topologies.\n\n"
            f"{ctx.rules_text}\n\n{ctx.skills_text}"
        )
        loop = self.make_loop(ctx)
        llm_out = await loop.run(
            system_prompt=system_prompt,
            user_prompt=ctx.envelope.prompt,
            role_tier=self.role_tier,
            allowed_tools=self.allowed_tools,
            max_turns=2,
            profile=ctx.envelope.model_profile,
            provider_override=ctx.envelope.provider_override,
            model_override=ctx.envelope.model_override,
            agent_name=self.name,
        )

        parsed = llm_out.get("parsed") if isinstance(llm_out.get("parsed"), dict) else {}
        llm_nodes_raw = parsed.get("nodes") if isinstance(parsed.get("nodes"), list) else []
        llm_edges_raw = parsed.get("edges") if isinstance(parsed.get("edges"), list) else []

        bp = ctx.blueprint
        bp.name = str(parsed.get("name") or adapted_template_name or _infer_blueprint_title(ctx.envelope.prompt, domain))
        bp.isaProfile = "isa101_high_perf"
        bp.viewMode = "split"

        # 3. Merge valid LLM-proposed nodes if >= 5 nodes were planned, normalizing to exact V2 format
        existing_ids = {n.nodeId for n in bp.nodes}
        if len(llm_nodes_raw) >= 5:
            for idx, raw_node in enumerate(llm_nodes_raw):
                if not isinstance(raw_node, dict):
                    continue
                node_id = str(raw_node.get("nodeId") or f"node_{len(bp.nodes) + 1}")
                if node_id in existing_ids:
                    continue
                comp_id, bridge_meta = _resolve_component(
                    str(raw_node.get("componentId") or "v6-cabinet-01"),
                    bridge_index,
                )
                col = idx % 5
                row = idx // 5
                raw_p2 = raw_node.get("pos2d") if isinstance(raw_node.get("pos2d"), dict) else {}
                x2 = _safe_float(raw_p2.get("x"), float(_COL_X_START + col * _COL_X_PITCH))
                y2 = _safe_float(raw_p2.get("y"), float(_ROW1_Y + row * 200))
                pos2d = {"x": round(x2, 1), "y": round(y2, 1), "width": V2_NODE_WIDTH, "height": V2_NODE_HEIGHT, "rotation": 0}
                transform3d = {
                    "position": align_2d_to_3d_position(x2, y2, V2_NODE_WIDTH, V2_NODE_HEIGHT, 0.0),
                    "rotation": [0.0, 0.0, 0.0],
                    "scale": [1.0, 1.0, 1.0],
                }
                label = str(raw_node.get("label") or f"EQ-{idx + 101}").strip() or f"EQ-{idx + 101}"
                asset_id = _first_label_token(label, f"EQ-{idx + 101}")
                try:
                    node = SceneNodeSpec(
                        nodeId=node_id,
                        componentId=comp_id,
                        deviceId=raw_node.get("deviceId") or f"dev_{idx + 1:02d}",
                        layerId=str(raw_node.get("layerId") or "layer-main"),
                        label=label,
                        pos2d=pos2d,
                        transform3d=transform3d,
                        styleOverrides=build_v2_style_overrides(
                            comp_id,
                            area_id="Z01",
                            asset_id=asset_id,
                            name=label,
                            bridge_meta=bridge_meta,
                        ),
                    )
                    bp.nodes.append(node)
                    bp.bindings.extend(_bindings_for_equipment(node.nodeId, asset_id, comp_id))
                    existing_ids.add(node.nodeId)
                except Exception:
                    continue

        # 4. Prefer adapted live Design Library template if fetched and blueprint is still empty
        if not bp.nodes and adapted_nodes:
            bp.layers = adapted_layers
            bp.nodes.extend(adapted_nodes)
            bp.edges.extend(adapted_edges)
            bp.bindings.extend(adapted_bindings)

        # 5. Deterministically synthesize rich 8-9 node V2 industrial topology if still empty
        if not bp.nodes:
            layers, nodes, edges, bindings = _synthesize_domain_topology(domain, ctx.envelope.prompt, bridge_index)
            bp.layers = layers
            bp.nodes.extend(nodes)
            bp.edges.extend(edges)
            bp.bindings.extend(bindings)

        # 5b. Hydrate any chosen node missing from bridge_index via live `component_get` (never fabricate URLs)
        if bridge_online and bp.nodes:
            fetched_cids: set[str] = set()
            for node in bp.nodes:
                cid_low = node.componentId.strip().lower()
                if cid_low in bridge_index or cid_low in fetched_cids:
                    continue
                fetched_cids.add(cid_low)
                detail = await self._safe_invoke(ctx, "component_get", {"id_or_slug": node.componentId})
                if isinstance(detail, dict) and detail.get("ok"):
                    comp_obj = detail.get("component") if isinstance(detail.get("component"), dict) else detail
                    if isinstance(comp_obj, dict):
                        bridge_index[cid_low] = comp_obj
            for node in bp.nodes:
                cid_low = node.componentId.strip().lower()
                b_meta = bridge_index.get(cid_low)
                if isinstance(b_meta, dict):
                    a2d = _extract_verified_asset_url(b_meta, "asset2dUrl", "asset_2d_url")
                    a3d = _extract_verified_asset_url(b_meta, "asset3dUrl", "asset_3d_url")
                    if a2d:
                        node.styleOverrides["asset2dUrl"] = a2d
                    if a3d:
                        node.styleOverrides["asset3dUrl"] = a3d

        # 6. Merge any valid LLM edges (normalized to canonical ports & mediums)
        valid_node_ids = {n.nodeId for n in bp.nodes}
        existing_edge_pairs = {(e.fromNodeId, e.toNodeId) for e in bp.edges}
        for raw_edge in llm_edges_raw:
            if not isinstance(raw_edge, dict):
                continue
            fn = str(raw_edge.get("fromNodeId") or "")
            tn = str(raw_edge.get("toNodeId") or "")
            if fn in valid_node_ids and tn in valid_node_ids and fn != tn and (fn, tn) not in existing_edge_pairs:
                bp.edges.append(
                    SceneEdgeSpec(
                        edgeId=str(raw_edge.get("edgeId") or f"edge_{len(bp.edges) + 1:02d}"),
                        fromNodeId=fn,
                        fromPortKey=normalize_port(raw_edge.get("fromPortKey"), "out"),
                        toNodeId=tn,
                        toPortKey=normalize_port(raw_edge.get("toPortKey"), "in"),
                        medium=normalize_medium(raw_edge.get("medium"), "fluid"),
                    )
                )
                existing_edge_pairs.add((fn, tn))

        if not bp.edges and len(bp.nodes) >= 2:
            for idx in range(len(bp.nodes) - 1):
                src = bp.nodes[idx]
                dst = bp.nodes[idx + 1]
                medium = "electrical" if ("vfd" in src.componentId or "solar" in src.componentId) else (
                    "signal" if ("hmi" in dst.componentId or "plc" in dst.componentId) else "fluid"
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

        # 7. Attach full workcell faceplate & bindings on robotics workcells
        if domain == "robotics":
            robot_node = next((n for n in bp.nodes if "robot" in n.componentId.lower()), None)
            if robot_node is not None and robot_node.faceplate is None:
                fp, fp_bindings, fp_proposed = _build_robotics_cell_faceplate(robot_node, ctx.writable_tags)
                robot_node.faceplate = fp
                bp.faceplates = [f for f in bp.faceplates if f.nodeId != robot_node.nodeId]
                bp.faceplates.append(fp.model_copy(deep=True))
                existing_bsigs = {(b.nodeId, b.tagKey, b.behaviorType) for b in bp.bindings}
                for bnd in fp_bindings:
                    sig = (bnd.nodeId, bnd.tagKey, bnd.behaviorType)
                    if sig not in existing_bsigs:
                        bp.bindings.append(bnd)
                        existing_bsigs.add(sig)
                existing_props = {p.tagKey for p in bp.proposedTagMappings}
                for prop in fp_proposed:
                    if prop.tagKey not in existing_props:
                        bp.proposedTagMappings.append(prop)
                        existing_props.add(prop.tagKey)

        note = (
            f"LeadArchitect planned Design Library V2 '{bp.name}' ({domain}): "
            f"{len(bp.nodes)} node(s) [148x122], {len(bp.edges)} canonical edge(s), "
            f"{len(bp.bindings)} binding(s), bridge_components={len(bridge_index)}."
        )
        ctx.review_notes.append(note)
        await ctx.emit(
            "agent_step",
            self.name,
            note,
            {
                "domain": domain,
                "nodes": len(bp.nodes),
                "edges": len(bp.edges),
                "bindings": len(bp.bindings),
                "bridge_components": len(bridge_index),
                "adapted_template": adapted_template_name,
                "provider": llm_out.get("provider"),
            },
        )
        return {
            "domain": domain,
            "nodes": len(bp.nodes),
            "edges": len(bp.edges),
            "blueprint_name": bp.name,
        }
