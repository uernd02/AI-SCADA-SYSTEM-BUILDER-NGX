"""Protocol-Agnostic Interop Layer — MCP, A2A, OpenAI-Compatible API & Future Protocols."""

from .a2a_adapter import A2AProtocolAdapter
from .mcp_adapter import AGENT_TASK_TOOL_NAME, McpProtocolAdapter
from .openai_compat_adapter import OpenAICompatProtocolAdapter
from .registry import ProtocolRegistry

__all__ = [
    "AGENT_TASK_TOOL_NAME",
    "A2AProtocolAdapter",
    "McpProtocolAdapter",
    "OpenAICompatProtocolAdapter",
    "ProtocolRegistry",
]
