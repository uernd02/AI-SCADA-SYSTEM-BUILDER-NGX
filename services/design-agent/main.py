"""Standalone Uvicorn Entrypoint for MERGE Design Builder AI.

Runs on `127.0.0.1:8787` by default (configurable via `DESIGN_AGENT_HOST` / `DESIGN_AGENT_PORT`).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# Ensure `src/` is importable even when invoked directly via `python main.py`
_SERVICE_ROOT = Path(__file__).resolve().parent
_SRC_DIR = _SERVICE_ROOT / "src"
if str(_SRC_DIR) not in sys.path:
    sys.path.insert(0, str(_SRC_DIR))

import uvicorn

from design_agent.transport.api import create_app


def get_app():
    return create_app(base_dir=_SERVICE_ROOT)


app = get_app()


if __name__ == "__main__":
    host = os.getenv("DESIGN_AGENT_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.getenv("DESIGN_AGENT_PORT", "8787"))
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level=os.getenv("DESIGN_AGENT_LOG_LEVEL", "info").lower(),
    )
