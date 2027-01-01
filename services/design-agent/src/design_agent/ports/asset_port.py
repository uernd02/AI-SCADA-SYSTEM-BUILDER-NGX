"""Pure AssetGeneratorPort — Abstracts 2D SVG, 3D Parametric CAD/Robotics GLB, and PNG preview engines."""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from ..domain.contracts import GeneratedAsset


@runtime_checkable
class AssetGeneratorPort(Protocol):
    kind: str  # "svg" | "glb" | "png"

    async def generate(self, spec: dict[str, Any]) -> GeneratedAsset: ...
