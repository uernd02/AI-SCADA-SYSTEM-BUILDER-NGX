"""Parametric 3D Industrial CAD & Articulated Robotics glTF 2.0 (.glb) Compiler.

Uses `trimesh` + `numpy` (offloaded via asyncio.to_thread) to generate lightweight,
PBR-shaded glTF 2.0 binary (.glb) models with canonical Design Studio hierarchy nodes
(`casing`, `part_rotor`, `part_status_led`, `PART_*`, `PORT_*`, `JOINT_*`) compatible
with Design Studio's Three.js viewport and Digital Twin kinematics.
"""

from __future__ import annotations

import asyncio
import base64
import math
import re
from typing import Any

import numpy as np
import trimesh

from ...domain.contracts import GeneratedAsset

MAX_PRIMITIVES = 128


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "model").lower()).strip("-")
    return slug or "model"


def _clamp_pos_float(val: Any, default: float, lo: float = 0.02, hi: float = 50.0) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(f):
        return default
    return max(lo, min(hi, f))


def _clamp_coord(val: Any, default: float = 0.0, limit: float = 500.0) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(f):
        return default
    return max(-limit, min(limit, f))


def _sanitize_rgba(raw: Any) -> list[int]:
    if not isinstance(raw, (list, tuple)) or len(raw) < 3:
        return [120, 138, 156, 255]
    vals = []
    for i in range(4):
        v = raw[i] if i < len(raw) else 255
        try:
            n = int(round(float(v)))
        except (TypeError, ValueError):
            n = 255 if i == 3 else 128
        vals.append(max(0, min(255, n)))
    return vals


def _apply_color(mesh: trimesh.Trimesh, rgba: list[int]) -> trimesh.Trimesh:
    color = np.array(_sanitize_rgba(rgba), dtype=np.uint8)
    mesh.visual.vertex_colors = np.tile(color, (len(mesh.vertices), 1))
    return mesh


def _make_translation(pos: list[float]) -> np.ndarray:
    m = np.eye(4, dtype=float)
    m[0, 3] = _clamp_coord(pos[0] if len(pos) > 0 else 0.0)
    m[1, 3] = _clamp_coord(pos[1] if len(pos) > 1 else 0.0)
    m[2, 3] = _clamp_coord(pos[2] if len(pos) > 2 else 0.0)
    return m


class GlbCadRoboticsGenerator:
    kind = "glb"

    async def generate(self, spec: dict[str, Any]) -> GeneratedAsset:
        return await asyncio.to_thread(self._generate_sync, spec)

    def _generate_sync(self, spec: dict[str, Any]) -> GeneratedAsset:
        name = str(spec.get("name") or "Industrial 3D Model").strip()
        archetype = str(spec.get("archetype") or spec.get("isa_role") or "vfd").strip().lower()
        primitives = spec.get("primitives")

        scene = trimesh.Scene()
        nodes_meta: list[str] = []

        if isinstance(primitives, list) and primitives:
            self._build_from_primitives(scene, primitives[:MAX_PRIMITIVES], nodes_meta)
        elif any(k in archetype for k in ("robot", "arm", "cobot", "6-dof", "palletizer")):
            self._build_6dof_robot(scene, nodes_meta)
        elif any(k in archetype for k in ("vfd", "drive", "inverter", "panel", "mcc")):
            self._build_vfd_cabinet(scene, nodes_meta)
        elif any(k in archetype for k in ("tank", "vessel", "silo", "boiler")):
            self._build_tank_vessel(scene, nodes_meta)
        elif any(k in archetype for k in ("conveyor", "agv", "gantry")):
            self._build_conveyor_module(scene, nodes_meta)
        else:
            self._build_pump_skid(scene, nodes_meta)

        glb_bytes = scene.export(file_type="glb")
        if isinstance(glb_bytes, str):
            glb_bytes = glb_bytes.encode("utf-8")

        slug = _slugify(name)
        b64 = base64.b64encode(glb_bytes).decode("ascii")
        total_faces = sum(len(g.faces) for g in scene.geometry.values() if isinstance(g, trimesh.Trimesh))

        return GeneratedAsset(
            kind="glb",
            name=name,
            filename=f"{slug}.glb",
            mime_type="model/gltf-binary",
            component_slug=slug,
            content_base64=b64,
            metadata={
                "archetype": archetype,
                "format": "design_library_v2",
                "byte_length": len(glb_bytes),
                "triangles": int(total_faces),
                "nodes": nodes_meta,
            },
        )

    def _add(self, scene: trimesh.Scene, node_name: str, mesh: trimesh.Trimesh, pos: list[float], nodes_meta: list[str]) -> None:
        base_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", node_name)[:48] or f"PART_{len(nodes_meta) + 1}"
        safe_name = base_name
        existing = set(nodes_meta)
        suffix = 2
        while safe_name in existing:
            tail = f"_{suffix}"
            safe_name = f"{base_name[: 48 - len(tail)]}{tail}"
            suffix += 1
        scene.add_geometry(mesh, node_name=safe_name, geom_name=f"geom_{safe_name}_{len(nodes_meta)}", transform=_make_translation(pos))
        nodes_meta.append(safe_name)

    def _build_from_primitives(self, scene: trimesh.Scene, primitives: list[dict[str, Any]], nodes_meta: list[str]) -> None:
        for idx, p in enumerate(primitives):
            if not isinstance(p, dict):
                continue
            shape = str(p.get("shape") or "box").lower()
            node_name = str(p.get("name") or f"PART_{idx + 1}")
            pos = p.get("position") if isinstance(p.get("position"), (list, tuple)) else [0.0, 0.0, 0.0]
            rgba = _sanitize_rgba(p.get("color"))
            if shape == "cylinder":
                mesh = trimesh.creation.cylinder(
                    radius=_clamp_pos_float(p.get("radius"), 0.3, 0.02, 20.0),
                    height=_clamp_pos_float(p.get("height"), 1.0, 0.02, 30.0),
                    sections=16,
                )
            elif shape == "sphere":
                mesh = trimesh.creation.icosphere(subdivisions=2, radius=_clamp_pos_float(p.get("radius"), 0.3, 0.02, 20.0))
            else:
                raw_size = p.get("size") if isinstance(p.get("size"), (list, tuple)) and len(p.get("size")) >= 3 else [1.0, 1.0, 1.0]
                extents = [
                    _clamp_pos_float(raw_size[0], 1.0),
                    _clamp_pos_float(raw_size[1], 1.0),
                    _clamp_pos_float(raw_size[2], 1.0),
                ]
                mesh = trimesh.creation.box(extents=extents)
            _apply_color(mesh, rgba)
            self._add(scene, node_name, mesh, list(pos), nodes_meta)

    def _build_6dof_robot(self, scene: trimesh.Scene, nodes_meta: list[str]) -> None:
        steel = [72, 84, 98, 255]
        chrome = [188, 198, 208, 255]
        safety_amber = [235, 160, 20, 255]
        accent_cyan = [14, 165, 233, 255]
        led_green = [16, 185, 129, 255]

        # Bolted pedestal base & flange
        self._add(scene, "casing", _apply_color(trimesh.creation.box(extents=[0.96, 0.10, 0.96]), [52, 62, 74, 255]), [0.0, 0.05, 0.0], nodes_meta)
        self._add(scene, "PART_PEDESTAL", _apply_color(trimesh.creation.cylinder(radius=0.42, height=0.22, sections=24), steel), [0.0, 0.21, 0.0], nodes_meta)
        for idx, (bx, bz) in enumerate(((-0.38, -0.38), (0.38, -0.38), (-0.38, 0.38), (0.38, 0.38)), start=1):
            self._add(scene, f"PART_FLANGE_BOLT_{idx}", _apply_color(trimesh.creation.cylinder(radius=0.035, height=0.06, sections=8), chrome), [bx, 0.13, bz], nodes_meta)

        # Articulated 6-DOF links & joints
        self._add(scene, "JOINT_BASE_YAW", _apply_color(trimesh.creation.cylinder(radius=0.28, height=0.30, sections=20), safety_amber), [0.0, 0.46, 0.0], nodes_meta)
        self._add(scene, "JOINT_SHOULDER", _apply_color(trimesh.creation.icosphere(subdivisions=2, radius=0.19), steel), [0.0, 0.70, 0.0], nodes_meta)
        self._add(scene, "PART_LOWER_ARM", _apply_color(trimesh.creation.box(extents=[0.19, 0.86, 0.19]), safety_amber), [0.0, 1.13, 0.0], nodes_meta)
        self._add(scene, "JOINT_ELBOW", _apply_color(trimesh.creation.icosphere(subdivisions=2, radius=0.16), steel), [0.0, 1.60, 0.0], nodes_meta)
        self._add(scene, "PART_UPPER_ARM", _apply_color(trimesh.creation.box(extents=[0.80, 0.15, 0.15]), safety_amber), [0.43, 1.60, 0.0], nodes_meta)
        self._add(scene, "JOINT_WRIST_PITCH", _apply_color(trimesh.creation.icosphere(subdivisions=2, radius=0.11), steel), [0.87, 1.60, 0.0], nodes_meta)
        self._add(scene, "part_rotor", _apply_color(trimesh.creation.cylinder(radius=0.08, height=0.12, sections=16), chrome), [0.97, 1.60, 0.0], nodes_meta)

        # Parallel gripper palm & dual gripper fingers
        self._add(scene, "PART_END_EFFECTOR", _apply_color(trimesh.creation.box(extents=[0.14, 0.16, 0.28]), accent_cyan), [1.08, 1.60, 0.0], nodes_meta)
        self._add(scene, "PART_GRIPPER_LEFT", _apply_color(trimesh.creation.box(extents=[0.18, 0.04, 0.04]), chrome), [1.22, 1.60, -0.09], nodes_meta)
        self._add(scene, "PART_GRIPPER_RIGHT", _apply_color(trimesh.creation.box(extents=[0.18, 0.04, 0.04]), chrome), [1.22, 1.60, 0.09], nodes_meta)

        # Studio status beacon & canonical ports
        self._add(scene, "part_status_led", _apply_color(trimesh.creation.cylinder(radius=0.045, height=0.06, sections=12), led_green), [0.0, 0.88, 0.18], nodes_meta)
        self._add(scene, "PORT_POWER", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [217, 119, 6, 255]), [-0.46, 0.14, 0.0], nodes_meta)
        self._add(scene, "PORT_SIGNAL", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [99, 102, 241, 255]), [0.46, 0.14, 0.0], nodes_meta)

    def _build_vfd_cabinet(self, scene: trimesh.Scene, nodes_meta: list[str]) -> None:
        # Molded industrial VFD enclosure with heatsink fins, backlit LCD, keypad, cooling fan & terminals
        self._add(scene, "casing", _apply_color(trimesh.creation.box(extents=[0.62, 1.16, 0.40]), [58, 72, 86, 255]), [0.0, 0.58, 0.0], nodes_meta)
        self._add(scene, "PART_BODY", _apply_color(trimesh.creation.box(extents=[0.54, 1.04, 0.04]), [182, 192, 200, 255]), [0.0, 0.60, 0.21], nodes_meta)
        for i in range(5):
            self._add(
                scene,
                f"PART_HEATSINK_{i + 1}",
                _apply_color(trimesh.creation.box(extents=[0.04, 1.08, 0.12]), [92, 104, 116, 255]),
                [-0.22 + i * 0.11, 0.58, -0.25],
                nodes_meta,
            )
        self._add(scene, "PART_DISPLAY", _apply_color(trimesh.creation.box(extents=[0.38, 0.22, 0.04]), [125, 183, 201, 255]), [0.0, 0.90, 0.24], nodes_meta)
        self._add(scene, "PART_KEYPAD", _apply_color(trimesh.creation.box(extents=[0.36, 0.26, 0.03]), [74, 86, 98, 255]), [0.0, 0.58, 0.24], nodes_meta)
        self._add(scene, "part_rotor", _apply_color(trimesh.creation.cylinder(radius=0.14, height=0.05, sections=16), [46, 56, 66, 255]), [0.0, 1.18, 0.0], nodes_meta)
        self._add(scene, "part_status_led", _apply_color(trimesh.creation.cylinder(radius=0.04, height=0.04, sections=12), [16, 185, 129, 255]), [-0.16, 0.74, 0.25], nodes_meta)
        self._add(scene, "PART_TERMINALS", _apply_color(trimesh.creation.box(extents=[0.44, 0.12, 0.08]), [31, 106, 74, 255]), [0.0, 0.12, 0.22], nodes_meta)
        self._add(scene, "PORT_POWER", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [217, 119, 6, 255]), [-0.34, 0.55, 0.0], nodes_meta)
        self._add(scene, "PORT_OUT", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [14, 165, 233, 255]), [0.34, 0.55, 0.0], nodes_meta)
        self._add(scene, "PORT_SIGNAL", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [99, 102, 241, 255]), [0.0, 1.24, 0.0], nodes_meta)

    def _build_tank_vessel(self, scene: trimesh.Scene, nodes_meta: list[str]) -> None:
        self._add(scene, "PART_BASE", _apply_color(trimesh.creation.box(extents=[1.65, 0.14, 1.65]), [64, 76, 90, 255]), [0.0, 0.07, 0.0], nodes_meta)
        self._add(scene, "casing", _apply_color(trimesh.creation.cylinder(radius=0.76, height=1.82, sections=24), [158, 170, 182, 255]), [0.0, 1.04, 0.0], nodes_meta)
        self._add(scene, "PART_FLANGE_TOP", _apply_color(trimesh.creation.cylinder(radius=0.28, height=0.14, sections=16), [110, 122, 134, 255]), [0.0, 2.02, 0.0], nodes_meta)
        self._add(scene, "PART_LIQUID", _apply_color(trimesh.creation.cylinder(radius=0.68, height=1.15, sections=20), [14, 165, 233, 200]), [0.0, 0.72, 0.0], nodes_meta)
        self._add(scene, "PART_SIGHT_GLASS", _apply_color(trimesh.creation.box(extents=[0.10, 1.20, 0.08]), [34, 195, 230, 255]), [0.0, 1.02, 0.78], nodes_meta)
        self._add(scene, "part_rotor", _apply_color(trimesh.creation.cylinder(radius=0.12, height=0.10, sections=12), [42, 92, 122, 255]), [0.0, 2.14, 0.0], nodes_meta)
        self._add(scene, "part_status_led", _apply_color(trimesh.creation.cylinder(radius=0.04, height=0.05, sections=12), [16, 185, 129, 255]), [0.32, 1.80, 0.68], nodes_meta)
        self._add(scene, "PORT_IN", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [14, 165, 233, 255]), [-0.80, 1.55, 0.0], nodes_meta)
        self._add(scene, "PORT_OUT", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [14, 165, 233, 255]), [0.80, 0.42, 0.0], nodes_meta)
        self._add(scene, "PORT_SIGNAL", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [99, 102, 241, 255]), [0.0, 2.22, 0.0], nodes_meta)

    def _build_conveyor_module(self, scene: trimesh.Scene, nodes_meta: list[str]) -> None:
        self._add(scene, "casing", _apply_color(trimesh.creation.box(extents=[2.65, 0.18, 0.74]), [82, 96, 112, 255]), [0.0, 0.72, 0.0], nodes_meta)
        self._add(scene, "PART_FRAME", _apply_color(trimesh.creation.box(extents=[2.45, 0.64, 0.10]), [64, 76, 88, 255]), [0.0, 0.34, 0.32], nodes_meta)
        self._add(scene, "PART_BELT", _apply_color(trimesh.creation.box(extents=[2.54, 0.06, 0.62]), [38, 46, 54, 255]), [0.0, 0.84, 0.0], nodes_meta)
        self._add(scene, "part_rotor", _apply_color(trimesh.creation.cylinder(radius=0.10, height=0.66, sections=16), [168, 178, 188, 255]), [1.26, 0.76, 0.0], nodes_meta)
        self._add(scene, "part_status_led", _apply_color(trimesh.creation.cylinder(radius=0.04, height=0.06, sections=12), [16, 185, 129, 255]), [0.0, 0.90, 0.38], nodes_meta)
        self._add(scene, "PORT_IN", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [100, 116, 139, 255]), [-1.36, 0.80, 0.0], nodes_meta)
        self._add(scene, "PORT_OUT", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [100, 116, 139, 255]), [1.36, 0.80, 0.0], nodes_meta)
        self._add(scene, "PORT_SIGNAL", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [99, 102, 241, 255]), [0.0, 0.98, 0.0], nodes_meta)

    def _build_pump_skid(self, scene: trimesh.Scene, nodes_meta: list[str]) -> None:
        self._add(scene, "PART_BASE", _apply_color(trimesh.creation.box(extents=[1.28, 0.14, 0.68]), [56, 68, 82, 255]), [0.0, 0.07, 0.0], nodes_meta)
        self._add(scene, "casing", _apply_color(trimesh.creation.cylinder(radius=0.25, height=0.58, sections=20), [41, 84, 107, 255]), [-0.24, 0.40, 0.0], nodes_meta)
        self._add(scene, "PART_MOTOR", _apply_color(trimesh.creation.box(extents=[0.22, 0.14, 0.18]), [76, 92, 108, 255]), [-0.24, 0.72, 0.0], nodes_meta)
        self._add(scene, "part_rotor", _apply_color(trimesh.creation.cylinder(radius=0.29, height=0.24, sections=20), [158, 172, 184, 255]), [0.32, 0.40, 0.0], nodes_meta)
        self._add(scene, "PART_FLANGE_IN", _apply_color(trimesh.creation.cylinder(radius=0.14, height=0.06, sections=14), [184, 194, 202, 255]), [0.56, 0.40, 0.0], nodes_meta)
        self._add(scene, "PART_FLANGE_OUT", _apply_color(trimesh.creation.cylinder(radius=0.13, height=0.06, sections=14), [184, 194, 202, 255]), [0.32, 0.72, 0.0], nodes_meta)
        self._add(scene, "part_status_led", _apply_color(trimesh.creation.cylinder(radius=0.035, height=0.05, sections=12), [16, 185, 129, 255]), [-0.24, 0.82, 0.0], nodes_meta)
        self._add(scene, "PORT_IN", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [14, 165, 233, 255]), [0.62, 0.40, 0.0], nodes_meta)
        self._add(scene, "PORT_OUT", _apply_color(trimesh.creation.box(extents=[0.08, 0.08, 0.08]), [14, 165, 233, 255]), [0.32, 0.78, 0.0], nodes_meta)
        self._add(scene, "PORT_SIGNAL", _apply_color(trimesh.creation.box(extents=[0.06, 0.06, 0.06]), [99, 102, 241, 255]), [-0.24, 0.90, 0.0], nodes_meta)
