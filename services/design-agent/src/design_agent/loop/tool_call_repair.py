"""Tool Call & JSON Output Repair — Rescues malformed JSON and fenced tool calls from local LLMs.

Small local models (e.g., Qwen2.5 7B via Ollama) frequently wrap JSON inside markdown
code fences, emit `<think>...</think>` blocks, add trailing commas, or output inline
`<tool_call>{...}</tool_call>` blocks instead of native OpenAI `tool_calls`.
"""

from __future__ import annotations

import ast
import json
import re
from typing import Any

from ..domain.contracts import new_id

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
_CODE_FENCE_RE = re.compile(r"```(?:json|JSON)?\s*\n?(.*?)```", re.DOTALL)
_TOOL_CALL_TAG_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.IGNORECASE | re.DOTALL)
_TRAILING_COMMA_RE = re.compile(r",\s*([}\]])")


def _try_parse_dict(candidate: str) -> dict[str, Any] | None:
    text = (candidate or "").strip()
    if not text:
        return None

    for attempt in (text, _TRAILING_COMMA_RE.sub(r"\1", text)):
        try:
            parsed = json.loads(attempt)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    # Safe Python literal fallback for single-quoted dicts emitted by small models
    cleaned = _TRAILING_COMMA_RE.sub(r"\1", text)
    cleaned = re.sub(r"\btrue\b", "True", cleaned)
    cleaned = re.sub(r"\bfalse\b", "False", cleaned)
    cleaned = re.sub(r"\bnull\b", "None", cleaned)
    try:
        parsed_lit = ast.literal_eval(cleaned)
        if isinstance(parsed_lit, dict):
            return parsed_lit
    except (SyntaxError, ValueError):
        pass
    return None


def _extract_balanced_braces(text: str) -> list[str]:
    """Extract top-level `{...}` substrings respecting JSON string escapes."""
    candidates: list[str] = []
    depth = 0
    start = -1
    in_string = False
    escape = False
    quote_char = ""

    for idx, ch in enumerate(text):
        if in_string:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == quote_char:
                in_string = False
            continue

        if ch in ('"', "'"):
            in_string = True
            quote_char = ch
        elif ch == "{":
            if depth == 0:
                start = idx
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and start >= 0:
                    candidates.append(text[start : idx + 1])
                    start = -1
    return candidates


def extract_json_object(raw: Any) -> dict[str, Any] | None:
    """Extract and repair the first valid JSON object from arbitrary LLM text."""
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str) or not raw.strip():
        return None

    cleaned = _THINK_BLOCK_RE.sub("", raw).strip()

    # 1. Direct parse
    direct = _try_parse_dict(cleaned)
    if direct is not None:
        return direct

    # 2. Fenced code blocks
    for match in _CODE_FENCE_RE.finditer(cleaned):
        fenced = _try_parse_dict(match.group(1))
        if fenced is not None:
            return fenced

    # 3. Balanced brace scan across raw prose
    for block in _extract_balanced_braces(cleaned):
        parsed = _try_parse_dict(block)
        if parsed is not None:
            return parsed

    return None


def _repair_arguments(raw_args: Any) -> dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str):
        parsed = extract_json_object(raw_args)
        if parsed is not None:
            return parsed
    return {}


def normalize_tool_calls(llm_resp: dict[str, Any]) -> list[dict[str, Any]]:
    """Normalize native LiteLLM/OpenAI `tool_calls` OR inline Qwen/fenced JSON tool calls.

    Returns a clean list of dicts:
        `[{"id": "call_...", "name": "tool_name", "arguments": {...}}]`
    """
    if not isinstance(llm_resp, dict):
        return []

    normalized: list[dict[str, Any]] = []
    raw_calls = llm_resp.get("tool_calls") or []

    if isinstance(raw_calls, list):
        for tc in raw_calls:
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
            name = str(fn.get("name") or tc.get("name") or tc.get("tool") or "").strip()
            if not name:
                continue
            raw_args = fn.get("arguments", tc.get("arguments", tc.get("args", {})))
            normalized.append(
                {
                    "id": str(tc.get("id") or new_id("call")),
                    "name": name,
                    "arguments": _repair_arguments(raw_args),
                }
            )

    if normalized:
        return normalized

    # Fallback: inspect `content` for `<tool_call>{...}</tool_call>` or inline JSON tool requests
    content = str(llm_resp.get("content") or "")
    if not content.strip():
        return []

    for match in _TOOL_CALL_TAG_RE.finditer(content):
        obj = extract_json_object(match.group(1))
        if not obj:
            continue
        name = str(obj.get("name") or obj.get("tool") or "").strip()
        if name:
            normalized.append(
                {
                    "id": str(obj.get("id") or new_id("call")),
                    "name": name,
                    "arguments": _repair_arguments(obj.get("arguments", obj.get("args", {}))),
                }
            )

    if normalized:
        return normalized

    # Check if content itself is a single JSON object containing `tool_calls` or `tool` + `arguments`
    obj = extract_json_object(content)
    if obj:
        embedded_list = obj.get("tool_calls")
        if isinstance(embedded_list, list):
            for item in embedded_list:
                if not isinstance(item, dict):
                    continue
                fn = item.get("function") if isinstance(item.get("function"), dict) else item
                name = str(fn.get("name") or fn.get("tool") or "").strip()
                if name:
                    normalized.append(
                        {
                            "id": str(item.get("id") or new_id("call")),
                            "name": name,
                            "arguments": _repair_arguments(fn.get("arguments", fn.get("args", {}))),
                        }
                    )
        elif obj.get("tool") and isinstance(obj.get("tool"), str):
            normalized.append(
                {
                    "id": str(obj.get("id") or new_id("call")),
                    "name": obj["tool"].strip(),
                    "arguments": _repair_arguments(obj.get("arguments", obj.get("args", {}))),
                }
            )

    return normalized
