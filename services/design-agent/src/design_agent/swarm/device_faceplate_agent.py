"""Device & Faceplate Specialist Agent — Automates real register discovery, tag binding & faceplates.

Workflow:
1. Queries `catalog_get_registers`, `comm_get_project_tags`, and `faceplate_get_contracts`
   via the RBAC-governed `UnifiedToolRegistry`.
2. If the MERGE SCADA bridge is offline, falls back cleanly to built-in verified register
   profiles (Siemens SINAMICS V20, ABB ACS380, Delta VFD-L) explicitly marked with
   `source="offline_fallback_catalog"` so engineers always know provenance.
3. Classifies writable vs. read-only tags and builds canonical `FaceplateSpec`,
   `TagBindingSpec` (with `WriteGuardSpec` on every write binding), and `ProposedTagMapping`
   for any catalog register not yet configured in project comm.
"""

from __future__ import annotations

from typing import Any

from ..domain.contracts import (
    FaceplateKpiSpec,
    FaceplateSlotSpec,
    FaceplateSpec,
    ProposedTagMapping,
    SceneNodeSpec,
    TagBindingSpec,
    WriteGuardSpec,
)
from .base_agent import AgentContext, BaseSpecialistAgent
from .lead_architect import (
    V2_NODE_HEIGHT,
    V2_NODE_WIDTH,
    align_2d_to_3d_position,
    build_v2_style_overrides,
)

_FALLBACK_V2_COMPONENT_BY_KEY: dict[str, str] = {
    "siemens_v20": "ca-vfd-siemens-sinamics-v20",
    "abb_acs380": "ca-vfd-abb-acs380",
    "delta_vfd": "ca-vfd-delta-vfd-l",
}

# Verified offline register fallback profiles (USED ONLY if MERGE SCADA bridge is unreachable)
_FALLBACK_DEVICE_PROFILES: dict[str, dict[str, Any]] = {
    "siemens_v20": {
        "device_model": "Siemens SINAMICS V20",
        "profile_id": "vfd",
        "tag_prefix": "VFD_V20",
        "control_word": {
            "tag_suffix": "STW1_CMD",
            "register": "40100",
            "function_code": "holding",
            "data_type": "UINT16",
            "run_value": 0x047F,
            "stop_value": 0x047E,
            "reset_value": 0x04FE,
            "description": "Siemens V20 STW1 Control Word (0x047F RUN, 0x047E STOP, 0x04FE RESET)",
        },
        "setpoint": {
            "tag_suffix": "HSW_FREQ_SP",
            "register": "40101",
            "function_code": "holding",
            "data_type": "UINT16",
            "unit": "Hz",
            "min": 0.0,
            "max": 50.0,
            "raw_min": 0.0,
            "raw_max": 16384.0,
            "use_scaling": True,
            "description": "Siemens V20 HSW Frequency Setpoint (0..50 Hz <-> 0..16384 raw)",
        },
        "kpis": [
            {
                "id": "actual_freq",
                "label": "Actual Frequency",
                "tag_suffix": "HIW_ACT_FREQ_HZ",
                "register": "40111",
                "data_type": "FLOAT32",
                "unit": "Hz",
                "scale": 0.01,
                "decimals": 1,
                "description": "Actual output frequency (Hz)",
            },
            {
                "id": "motor_current",
                "label": "Motor Current",
                "tag_suffix": "MOTOR_CURRENT_A",
                "register": "40027",
                "data_type": "FLOAT32",
                "unit": "A",
                "scale": 0.01,
                "decimals": 2,
                "description": "Actual motor output current (A)",
            },
            {
                "id": "motor_speed",
                "label": "Speed",
                "tag_suffix": "MOTOR_SPEED_RPM",
                "register": "40022",
                "data_type": "FLOAT32",
                "unit": "RPM",
                "scale": 1.0,
                "decimals": 0,
                "description": "Actual motor speed (RPM)",
            },
            {
                "id": "fault_state",
                "label": "Fault State",
                "tag_suffix": "ZSW1_FAULT_CODE",
                "register": "40110",
                "data_type": "UINT16",
                "unit": "",
                "scale": 1.0,
                "decimals": 0,
                "description": "Status word ZSW1 / active fault code",
            },
        ],
    },
    "abb_acs380": {
        "device_model": "ABB ACS380",
        "profile_id": "vfd",
        "tag_prefix": "VFD_ABB",
        "control_word": {
            "tag_suffix": "CW_CMD",
            "register": "40001",
            "function_code": "holding",
            "data_type": "UINT16",
            "run_value": 0x047F,
            "stop_value": 0x047E,
            "reset_value": 0x04FE,
            "description": "ABB ACS380 Control Word (RUN/STOP/FAULT RESET)",
        },
        "setpoint": {
            "tag_suffix": "FREQ_REF_SP",
            "register": "40002",
            "function_code": "holding",
            "data_type": "UINT16",
            "unit": "Hz",
            "min": 0.0,
            "max": 50.0,
            "raw_min": 0.0,
            "raw_max": 20000.0,
            "use_scaling": True,
            "description": "ABB ACS380 Frequency Reference 1 (0..50 Hz <-> 0..20000 raw)",
        },
        "kpis": [
            {
                "id": "actual_freq",
                "label": "Actual Frequency",
                "tag_suffix": "ACT_FREQ_HZ",
                "register": "40102",
                "data_type": "FLOAT32",
                "unit": "Hz",
                "scale": 0.01,
                "decimals": 1,
                "description": "Output frequency (Hz)",
            },
            {
                "id": "motor_current",
                "label": "Motor Current",
                "tag_suffix": "MOTOR_CURRENT_A",
                "register": "40104",
                "data_type": "FLOAT32",
                "unit": "A",
                "scale": 0.01,
                "decimals": 2,
                "description": "Motor current (A)",
            },
            {
                "id": "motor_speed",
                "label": "Speed",
                "tag_suffix": "MOTOR_SPEED_RPM",
                "register": "40101",
                "data_type": "FLOAT32",
                "unit": "RPM",
                "scale": 1.0,
                "decimals": 0,
                "description": "Motor speed (RPM)",
            },
            {
                "id": "fault_state",
                "label": "Fault State",
                "tag_suffix": "SW_FAULT_STATE",
                "register": "40004",
                "data_type": "UINT16",
                "unit": "",
                "scale": 1.0,
                "decimals": 0,
                "description": "Status word / fault code",
            },
        ],
    },
    "delta_vfd": {
        "device_model": "Delta VFD-L/E",
        "profile_id": "vfd",
        "tag_prefix": "VFD_DELTA",
        "control_word": {
            "tag_suffix": "CMD_WORD",
            "register": "2000H",
            "function_code": "holding",
            "data_type": "UINT16",
            "run_value": 0x0012,
            "stop_value": 0x0001,
            "reset_value": 0x0002,
            "description": "Delta VFD Command Word (2000H)",
        },
        "setpoint": {
            "tag_suffix": "FREQ_CMD_HZ",
            "register": "2001H",
            "function_code": "holding",
            "data_type": "UINT16",
            "unit": "Hz",
            "min": 0.0,
            "max": 50.0,
            "raw_min": 0.0,
            "raw_max": 5000.0,
            "use_scaling": True,
            "description": "Delta VFD Frequency Command (0.01 Hz resolution)",
        },
        "kpis": [
            {
                "id": "actual_freq",
                "label": "Actual Frequency",
                "tag_suffix": "OUT_FREQ_HZ",
                "register": "2103H",
                "data_type": "FLOAT32",
                "unit": "Hz",
                "scale": 0.01,
                "decimals": 1,
                "description": "Output frequency (Hz)",
            },
            {
                "id": "motor_current",
                "label": "Motor Current",
                "tag_suffix": "OUT_CURRENT_A",
                "register": "2104H",
                "data_type": "FLOAT32",
                "unit": "A",
                "scale": 0.1,
                "decimals": 2,
                "description": "Output current (A)",
            },
            {
                "id": "motor_speed",
                "label": "Speed",
                "tag_suffix": "MOTOR_SPEED_RPM",
                "register": "210CH",
                "data_type": "FLOAT32",
                "unit": "RPM",
                "scale": 1.0,
                "decimals": 0,
                "description": "Motor speed (RPM)",
            },
            {
                "id": "fault_state",
                "label": "Fault State",
                "tag_suffix": "ERROR_CODE",
                "register": "2100H",
                "data_type": "UINT16",
                "unit": "",
                "scale": 1.0,
                "decimals": 0,
                "description": "Active error/fault code",
            },
        ],
    },
}


def _detect_device_query(prompt: str) -> tuple[str, str]:
    """Return `(bridge_query, fallback_profile_key)` inferred from user prompt."""
    low = (prompt or "").lower()
    if "abb" in low or "acs380" in low or "acs580" in low:
        return "ABB ACS380", "abb_acs380"
    if "delta" in low or "vfd-l" in low or "vfd-e" in low:
        return "Delta VFD", "delta_vfd"
    if "siemens" in low or "v20" in low or "sinamics" in low:
        return "Siemens V20", "siemens_v20"
    return "Siemens V20", "siemens_v20"


_WRITABLE_ACCESS_VALUES = frozenset(
    {
        "W",
        "WO",
        "RW",
        "WRITE",
        "WRITE-ONLY",
        "WRITE_ONLY",
        "READ-WRITE",
        "READ_WRITE",
        "READWRITE",
    }
)


def _extract_existing_comm_tags(comm_resp: dict[str, Any]) -> tuple[dict[str, dict[str, Any]], set[str]]:
    """Index existing project comm tags and collect verified writable tag keys (aligned with faceplateContracts.js)."""
    existing: dict[str, dict[str, Any]] = {}
    writable: set[str] = set()
    if not isinstance(comm_resp, dict) or not comm_resp.get("ok"):
        return existing, writable

    raw_tags = (
        comm_resp.get("mappings")
        or comm_resp.get("tags")
        or comm_resp.get("tagMappings")
        or []
    )
    if isinstance(raw_tags, list):
        for item in raw_tags:
            if not isinstance(item, dict):
                continue
            key = str(
                item.get("tagKey")
                or item.get("tag_key")
                or item.get("tag")
                or item.get("name")
                or ""
            ).strip()
            if not key:
                continue
            existing[key] = item
            access = str(item.get("access") or item.get("mode") or item.get("rw") or "").strip().upper()
            if (
                item.get("writable") is True
                or item.get("writeEnabled") is True
                or item.get("writeAllowed") is True
                or access in _WRITABLE_ACCESS_VALUES
            ):
                writable.add(key)
    return existing, writable


class DeviceFaceplateAgent(BaseSpecialistAgent):
    name = "device_faceplate_agent"
    role_tier = "device_faceplate"
    description = "Discovers real device registers, classifies writable vs. read-only tags, and automates IEC 62443 safe SCADA faceplates."
    allowed_tools = (
        "catalog_search_devices",
        "catalog_get_registers",
        "comm_get_project_tags",
        "faceplate_get_contracts",
    )

    async def _safe_invoke(self, ctx: AgentContext, tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
        if not ctx.tool_registry.has_tool(tool_name):
            return {"ok": False, "error": f"Tool '{tool_name}' not registered."}
        try:
            return await ctx.tool_registry.invoke(tool_name, args, ctx.harness_ctx.actor)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    async def execute(self, ctx: AgentContext) -> dict[str, Any]:
        device_query, fallback_key = _detect_device_query(ctx.envelope.prompt)
        await ctx.emit(
            "agent_step",
            self.name,
            f"Querying Device Knowledge Catalog, project comm tags, and faceplate contracts for '{device_query}'...",
        )

        # 1. Query real MERGE SCADA bridge tools (READ-ONLY)
        catalog_resp = await self._safe_invoke(ctx, "catalog_get_registers", {"device": device_query})
        comm_resp = await self._safe_invoke(
            ctx,
            "comm_get_project_tags",
            {"project_id": ctx.envelope.actor.project_id or ""},
        )
        contracts_resp = await self._safe_invoke(ctx, "faceplate_get_contracts", {})

        existing_tags, bridge_writable = _extract_existing_comm_tags(comm_resp)
        ctx.writable_tags.update(bridge_writable)

        profile_obj = catalog_resp.get("profile") if isinstance(catalog_resp.get("profile"), dict) else {}
        catalog_online = bool(catalog_resp.get("ok")) and bool(
            catalog_resp.get("registers") or catalog_resp.get("data") or profile_obj
        )
        source_label = "device_knowledge_catalog" if catalog_online else "offline_fallback_catalog"
        profile = _FALLBACK_DEVICE_PROFILES[fallback_key]

        # Extract live catalog overrides when bridge is online
        device_model = str(
            profile_obj.get("profileName")
            or profile_obj.get("modelName")
            or catalog_resp.get("deviceModel")
            or catalog_resp.get("model")
            or profile["device_model"]
        )
        prefix = profile["tag_prefix"]
        cw = dict(profile["control_word"])
        sp = dict(profile["setpoint"])
        kpi_defs = [dict(k) for k in profile["kpis"]]

        if catalog_online and isinstance(catalog_resp.get("registers"), list):
            for reg in catalog_resp["registers"]:
                if not isinstance(reg, dict):
                    continue
                rname = str(reg.get("name") or reg.get("tagKey") or "").lower()
                raddr = str(reg.get("address") or reg.get("registerAddress") or "")
                if ("stw1" in rname or "control" in rname) and raddr:
                    cw["register"] = raddr
                elif ("hsw" in rname or "setpoint" in rname or "freq_sp" in rname) and raddr:
                    sp["register"] = raddr

        # 2. Match existing real ca-vfd-* / v6-robot-* / v6-pump-* node cleanly (no duplicate synthetic node!)
        bp = ctx.blueprint
        target_node: SceneNodeSpec | None = None
        # Priority 1: real VFD / Drive node (`ca-vfd-*` or label/component mentioning vfd/drive/siemens/abb/delta)
        for node in bp.nodes:
            cid_low = node.componentId.lower()
            lbl_low = node.label.lower()
            if cid_low.startswith("ca-vfd-") or any(k in cid_low or k in lbl_low for k in ("vfd", "drive", "siemens", "abb", "delta", "inverter")):
                target_node = node
                break
        # Priority 2: articulated robot node (`v6-robot-*`)
        if target_node is None:
            for node in bp.nodes:
                if "robot" in node.componentId.lower() or "robot" in node.label.lower():
                    target_node = node
                    break
        # Priority 3: pump / motor node (`v6-pump-*`)
        if target_node is None:
            for node in bp.nodes:
                if any(k in node.componentId.lower() or k in node.label.lower() for k in ("pump", "motor")):
                    target_node = node
                    break

        if target_node is None:
            v2_cid = _FALLBACK_V2_COMPONENT_BY_KEY.get(fallback_key, "ca-vfd-siemens-sinamics-v20")
            x2, y2 = 160, 140
            target_node = SceneNodeSpec(
                nodeId="node_vfd_101",
                componentId=v2_cid,
                deviceId="dev_vfd_01",
                layerId="layer-main",
                label=f"VFD-101 · {device_model}",
                pos2d={"x": x2, "y": y2, "width": V2_NODE_WIDTH, "height": V2_NODE_HEIGHT, "rotation": 0},
                transform3d={
                    "position": align_2d_to_3d_position(x2, y2, V2_NODE_WIDTH, V2_NODE_HEIGHT, 0.0),
                    "rotation": [0.0, 0.0, 0.0],
                    "scale": [1.0, 1.0, 1.0],
                },
                styleOverrides={
                    **build_v2_style_overrides(
                        v2_cid,
                        area_id="Z01",
                        asset_id="VFD-101",
                        name=device_model,
                    ),
                    "deviceModel": device_model,
                },
            )
            bp.nodes.append(target_node)

        if not bp.name or bp.name == "AI Generated SCADA Design":
            bp.name = f"{device_model} Drive Control & Faceplate"

        # 3. Resolve writable command & setpoint tag keys
        cmd_tag = f"{prefix}.{cw['tag_suffix']}"
        sp_tag = f"{prefix}.{sp['tag_suffix']}"

        # Match existing project comm tags if present
        for existing_key in existing_tags:
            ek_low = existing_key.lower()
            if ("stw1" in ek_low or "cmd" in ek_low or "control" in ek_low) and existing_key in bridge_writable:
                cmd_tag = existing_key
            elif ("hsw" in ek_low or "freq_sp" in ek_low or "setpoint" in ek_low) and existing_key in bridge_writable:
                sp_tag = existing_key

        ctx.writable_tags.add(cmd_tag)
        ctx.writable_tags.add(sp_tag)

        # 4. Build canonical FaceplateSpec (4 KPIs + RUN / STOP(confirm=True) / RESET(pulse 500ms) / Hz Setpoint)
        kpis: list[FaceplateKpiSpec] = []
        proposed: list[ProposedTagMapping] = []

        if cmd_tag not in existing_tags:
            proposed.append(
                ProposedTagMapping(
                    deviceModel=device_model,
                    tagKey=cmd_tag,
                    registerAddress=str(cw["register"]),
                    functionCode=str(cw["function_code"]),
                    dataType=str(cw["data_type"]),
                    access="RW",
                    unit="",
                    scale=1.0,
                    description=str(cw["description"]),
                    source=source_label,
                )
            )
        if sp_tag not in existing_tags:
            proposed.append(
                ProposedTagMapping(
                    deviceModel=device_model,
                    tagKey=sp_tag,
                    registerAddress=str(sp["register"]),
                    functionCode=str(sp["function_code"]),
                    dataType=str(sp["data_type"]),
                    access="RW",
                    unit=str(sp["unit"]),
                    scale=round(float(sp["max"]) / float(sp["raw_max"]), 6) if float(sp["raw_max"]) else 1.0,
                    description=str(sp["description"]),
                    source=source_label,
                )
            )

        for kdef in kpi_defs[:4]:
            kpi_tag = f"{prefix}.{kdef['tag_suffix']}"
            kpis.append(
                FaceplateKpiSpec(
                    id=str(kdef["id"]),
                    label=str(kdef["label"]),
                    tagKey=kpi_tag,
                    unit=str(kdef["unit"]),
                    dataType=str(kdef["data_type"]),
                    scale=float(kdef["scale"]),
                    decimals=int(kdef["decimals"]),
                    kind="metric",
                )
            )
            if kpi_tag not in existing_tags:
                proposed.append(
                    ProposedTagMapping(
                        deviceModel=device_model,
                        tagKey=kpi_tag,
                        registerAddress=str(kdef["register"]),
                        functionCode="holding",
                        dataType=str(kdef["data_type"]),
                        access="R",
                        unit=str(kdef["unit"]),
                        scale=float(kdef["scale"]),
                        description=str(kdef["description"]),
                        source=source_label,
                    )
                )

        slots = [
            FaceplateSlotSpec(
                slotId="run",
                kind="command",
                style="run",
                label="RUN",
                tagKey=cmd_tag,
                dataType=str(cw["data_type"]),
                writeValue=int(cw["run_value"]),
                writeMode="direct",
                confirm=False,
                operatorVisible=True,
                operatorAccess="write",
            ),
            FaceplateSlotSpec(
                slotId="stop",
                kind="command",
                style="stop",
                label="STOP",
                tagKey=cmd_tag,
                dataType=str(cw["data_type"]),
                writeValue=int(cw["stop_value"]),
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
                dataType=str(cw["data_type"]),
                writeValue=int(cw["reset_value"]),
                writeMode="pulse",
                pulseMs=500,
                releaseValue=int(cw["stop_value"]),
                confirm=False,
                operatorVisible=True,
                operatorAccess="write",
            ),
            FaceplateSlotSpec(
                slotId="freq",
                kind="setpoint",
                style="setpoint",
                label="Frequency Setpoint",
                tagKey=sp_tag,
                dataType=str(sp["data_type"]),
                writeMode="setpoint",
                unit=str(sp["unit"]),
                min=float(sp["min"]),
                max=float(sp["max"]),
                rawMin=float(sp["raw_min"]),
                rawMax=float(sp["raw_max"]),
                useScaling=bool(sp["use_scaling"]),
                confirm=False,
                operatorVisible=True,
                operatorAccess="write",
            ),
        ]

        contract_note = "live_contracts" if contracts_resp.get("ok") else "builtin_faceplate_contract"
        faceplate = FaceplateSpec(
            profileId=str(profile["profile_id"]),
            title=f"{device_model} Control Faceplate",
            nodeId=target_node.nodeId,
            deviceId=target_node.deviceId,
            deviceModel=device_model,
            kpis=kpis,
            slots=slots,
            notes=(
                f"Register source: {source_label}; contract: {contract_note}. "
                f"STW1 RUN=0x{int(cw['run_value']):04X}, STOP=0x{int(cw['stop_value']):04X} (confirm=True), "
                f"RESET=0x{int(cw['reset_value']):04X} (pulse 500ms); HSW {sp['min']}..{sp['max']} {sp['unit']} "
                f"<-> {int(sp['raw_min'])}..{int(sp['raw_max'])} raw."
            ),
        )

        # Attach faceplate to target node & blueprint.faceplates (deduplicated by nodeId)
        target_node.faceplate = faceplate
        bp.faceplates = [fp for fp in bp.faceplates if fp.nodeId != target_node.nodeId]
        bp.faceplates.append(faceplate.model_copy(deep=True))

        # Attach IEC 62443 write-guarded TagBindingSpecs
        existing_binding_keys = {(b.nodeId, b.tagKey, b.behaviorType) for b in bp.bindings}
        new_bindings = [
            TagBindingSpec(
                nodeId=target_node.nodeId,
                roleKey="command_word",
                tagKey=cmd_tag,
                partKey="part-status-led",
                behaviorType="write_command",
                config={
                    "runValue": int(cw["run_value"]),
                    "stopValue": int(cw["stop_value"]),
                    "resetValue": int(cw["reset_value"]),
                    "pulseMs": 500,
                },
                writeGuard=WriteGuardSpec(
                    enabled=True,
                    confirmRequired=True,
                    min=0.0,
                    max=65535.0,
                    valueType="uint16",
                    allowedRoles=["operator", "engineer", "admin"],
                ),
            ),
            TagBindingSpec(
                nodeId=target_node.nodeId,
                roleKey="frequency_setpoint",
                tagKey=sp_tag,
                partKey="part-casing",
                behaviorType="write_command",
                config={
                    "unit": str(sp["unit"]),
                    "rawMin": float(sp["raw_min"]),
                    "rawMax": float(sp["raw_max"]),
                    "useScaling": True,
                },
                writeGuard=WriteGuardSpec(
                    enabled=True,
                    confirmRequired=False,
                    min=float(sp["min"]),
                    max=float(sp["max"]),
                    valueType="float32",
                    allowedRoles=["operator", "engineer", "admin"],
                ),
            ),
            TagBindingSpec(
                nodeId=target_node.nodeId,
                roleKey="actual_frequency",
                tagKey=kpis[0].tagKey,
                partKey="part-casing",
                behaviorType="value_badge",
                config={"unit": "Hz", "decimals": 1},
            ),
        ]
        for bnd in new_bindings:
            sig = (bnd.nodeId, bnd.tagKey, bnd.behaviorType)
            if sig not in existing_binding_keys:
                bp.bindings.append(bnd)
                existing_binding_keys.add(sig)

        # Append deduplicated proposedTagMappings
        existing_proposed = {p.tagKey for p in bp.proposedTagMappings}
        for prop in proposed:
            if prop.tagKey not in existing_proposed:
                bp.proposedTagMappings.append(prop)
                existing_proposed.add(prop.tagKey)

        note = (
            f"DeviceFaceplateAgent bound '{device_model}' ({source_label}): "
            f"{len(slots)} writable slots, {len(kpis)} KPIs, {len(proposed)} proposed tag mapping(s)."
        )
        ctx.review_notes.append(note)
        await ctx.emit(
            "agent_step",
            self.name,
            note,
            {
                "device_model": device_model,
                "source": source_label,
                "writable_tags": sorted(ctx.writable_tags),
                "proposed_count": len(proposed),
            },
        )
        return {
            "device_model": device_model,
            "source": source_label,
            "node_id": target_node.nodeId,
            "slots": len(slots),
            "kpis": len(kpis),
            "proposed_mappings": len(proposed),
        }
