"""Protocol Registry — Pluggable runtime registry for all `InteropProtocolPort` adapters.

MCP is just one registered protocol adapter alongside A2A, OpenAI-Compatible API,
and any future agent/SCADA interop protocol.
"""

from __future__ import annotations

import threading
from typing import Any

from ..ports.protocol_port import InteropProtocolPort


class ProtocolRegistry:
    """Thread-safe registry for pluggable interoperability protocols."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._adapters: dict[str, InteropProtocolPort] = {}

    def register(self, adapter: InteropProtocolPort) -> None:
        protocol_id = (getattr(adapter, "protocol_id", "") or "").strip()
        if not protocol_id:
            raise ValueError("InteropProtocolPort.protocol_id must be a non-empty string.")
        if not isinstance(adapter, InteropProtocolPort):
            raise TypeError(
                f"Adapter '{protocol_id}' does not satisfy InteropProtocolPort protocol."
            )
        with self._lock:
            self._adapters[protocol_id] = adapter

    def unregister(self, protocol_id: str) -> bool:
        with self._lock:
            return self._adapters.pop(protocol_id, None) is not None

    def get(self, protocol_id: str) -> InteropProtocolPort | None:
        with self._lock:
            return self._adapters.get(protocol_id)

    def protocol_ids(self) -> list[str]:
        with self._lock:
            return sorted(self._adapters.keys())

    def list_protocols(self) -> list[dict[str, Any]]:
        with self._lock:
            adapters = [self._adapters[k] for k in sorted(self._adapters.keys())]
        return [adapter.describe() for adapter in adapters]
