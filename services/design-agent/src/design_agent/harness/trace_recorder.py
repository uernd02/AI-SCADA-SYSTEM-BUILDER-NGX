"""Harness Trace Recorder — Timestamped spans & events with mandatory secret redaction.

Every string stored in span names, agent labels, event messages, or arbitrary
nested metadata dicts/lists is sanitized through `domain.policies.redact_secrets`
before persistence in memory or export via `to_dict()`.

Uses `contextvars.ContextVar` with an immutable tuple stack so concurrent
`asyncio.gather()` specialist agents never corrupt each other's active `span_id`.
"""

from __future__ import annotations

import contextvars
import time
from typing import Any, Iterable

from design_agent.domain.contracts import new_id, utc_now_iso
from design_agent.domain.policies import redact_secrets


def _redact_deep(value: Any, extra_secrets: Iterable[str] = ()) -> Any:
    """Recursively apply `redact_secrets` to every string inside nested payloads."""
    if isinstance(value, str):
        return redact_secrets(value, extra_secrets=extra_secrets)
    if isinstance(value, dict):
        return {
            redact_secrets(str(k), extra_secrets=extra_secrets): _redact_deep(v, extra_secrets)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact_deep(item, extra_secrets) for item in value]
    if isinstance(value, tuple):
        return [_redact_deep(item, extra_secrets) for item in value]
    if isinstance(value, set):
        return sorted(
            (_redact_deep(item, extra_secrets) for item in value),
            key=lambda x: str(x),
        )
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return redact_secrets(str(value), extra_secrets=extra_secrets)


class TraceSpan:
    """A single timed execution span within a `TraceRecorder`.

    Usable either imperatively (`span = recorder.start_span(...); span.finish()`)
    or as a context manager (`with recorder.start_span(...) as span:`).
    """

    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        name: str,
        agent: str = "orchestrator",
        metadata: dict[str, Any] | None = None,
    ) -> None:
        self._recorder = recorder
        self._started_mono = time.monotonic()
        self._ctx_token: contextvars.Token[tuple[str, ...]] | None = None
        self.span_id: str = new_id("spn")
        self.name: str = recorder._redact_str(name)
        self.agent: str = recorder._redact_str(agent)
        self.started_at: str = utc_now_iso()
        self.ended_at: str | None = None
        self.duration_ms: float | None = None
        self.status: str = "running"
        self.metadata: dict[str, Any] = recorder._redact_dict(metadata or {})
        self.error: str | None = None

    def set_metadata(self, key: str, value: Any) -> None:
        safe_key = self._recorder._redact_str(key)
        self.metadata[safe_key] = self._recorder._redact_any(value)

    def finish(
        self,
        *,
        status: str = "ok",
        metadata: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> TraceSpan:
        if self.ended_at is None:
            self.ended_at = utc_now_iso()
            self.duration_ms = round((time.monotonic() - self._started_mono) * 1000.0, 2)
        self.status = self._recorder._redact_str(status)
        if metadata:
            self.metadata.update(self._recorder._redact_dict(metadata))
        if error is not None:
            self.error = self._recorder._redact_str(error)
        self._recorder._pop_active_span(self.span_id, self._ctx_token)
        self._ctx_token = None
        return self

    def __enter__(self) -> TraceSpan:
        return self

    def __exit__(self, exc_type: Any, exc: BaseException | None, _tb: Any) -> bool:
        if exc is not None:
            self.finish(status="error", error=f"{exc_type.__name__}: {exc}")
        else:
            self.finish(status="ok")
        return False

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "span_id": self.span_id,
            "name": self.name,
            "agent": self.agent,
            "started_at": self.started_at,
            "ended_at": self.ended_at,
            "duration_ms": self.duration_ms,
            "status": self.status,
            "metadata": dict(self.metadata),
        }
        if self.error is not None:
            payload["error"] = self.error
        return payload


class TraceRecorder:
    """Records structured, secret-redacted spans and events for a single agent task."""

    def __init__(
        self,
        task_id: str,
        thread_id: str = "",
        *,
        extra_secrets: Iterable[str] = (),
    ) -> None:
        self._extra_secrets: list[str] = [s for s in extra_secrets if s and len(s.strip()) >= 6]
        self.task_id: str = self._redact_str(task_id)
        self.thread_id: str = self._redact_str(thread_id)
        self.started_at: str = utc_now_iso()
        self._started_mono: float = time.monotonic()
        self._spans: list[TraceSpan] = []
        self._active_span_stack: contextvars.ContextVar[tuple[str, ...]] = contextvars.ContextVar(
            f"design_agent_trace_span_stack_{id(self)}",
            default=(),
        )
        self._events: list[dict[str, Any]] = []

    def add_extra_secrets(self, secrets: Iterable[str]) -> None:
        """Register additional runtime secret values so they are always redacted."""
        for secret in secrets:
            if secret and len(secret.strip()) >= 6 and secret not in self._extra_secrets:
                self._extra_secrets.append(secret)

    def _redact_str(self, text: str) -> str:
        return redact_secrets(text, extra_secrets=self._extra_secrets)

    def _redact_any(self, value: Any) -> Any:
        return _redact_deep(value, extra_secrets=self._extra_secrets)

    def _redact_dict(self, data: dict[str, Any]) -> dict[str, Any]:
        result = _redact_deep(data, extra_secrets=self._extra_secrets)
        return result if isinstance(result, dict) else {}

    def _push_active_span(self, span_id: str) -> contextvars.Token[tuple[str, ...]]:
        current = self._active_span_stack.get()
        return self._active_span_stack.set(current + (span_id,))

    def _pop_active_span(
        self,
        span_id: str,
        token: contextvars.Token[tuple[str, ...]] | None = None,
    ) -> None:
        current = self._active_span_stack.get()
        if token is not None and current and current[-1] == span_id:
            try:
                self._active_span_stack.reset(token)
                return
            except ValueError:
                pass
        if span_id in current:
            rev_idx = current[::-1].index(span_id)
            idx = len(current) - 1 - rev_idx
            self._active_span_stack.set(current[:idx] + current[idx + 1 :])

    def current_span_id(self) -> str | None:
        """Return the active span_id for the current execution/asyncio context."""
        stack = self._active_span_stack.get()
        return stack[-1] if stack else None

    def start_span(
        self,
        name: str,
        *,
        agent: str = "orchestrator",
        metadata: dict[str, Any] | None = None,
    ) -> TraceSpan:
        """Start and register a new timestamped execution span in the current context."""
        span = TraceSpan(self, name=name, agent=agent, metadata=metadata)
        self._spans.append(span)
        span._ctx_token = self._push_active_span(span.span_id)
        return span

    def end_span(
        self,
        span: TraceSpan,
        *,
        status: str = "ok",
        metadata: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> TraceSpan:
        """Explicitly complete a previously started span."""
        return span.finish(status=status, metadata=metadata, error=error)

    def record_event(
        self,
        kind: str,
        message: str,
        *,
        agent: str = "orchestrator",
        data: dict[str, Any] | None = None,
        span_id: str | None = None,
    ) -> dict[str, Any]:
        """Record a redacted, timestamped event associated with the task."""
        resolved_span_id = span_id or self.current_span_id()
        event: dict[str, Any] = {
            "event_id": new_id("trc"),
            "timestamp": utc_now_iso(),
            "elapsed_ms": round((time.monotonic() - self._started_mono) * 1000.0, 2),
            "kind": self._redact_str(kind),
            "agent": self._redact_str(agent),
            "message": self._redact_str(message),
            "span_id": resolved_span_id,
            "data": self._redact_dict(data or {}),
        }
        self._events.append(event)
        return event

    @property
    def spans(self) -> list[TraceSpan]:
        return list(self._spans)

    @property
    def events(self) -> list[dict[str, Any]]:
        return list(self._events)

    def to_dict(self) -> dict[str, Any]:
        """Export full trace tree and event timeline as a secret-safe dictionary."""
        return {
            "task_id": self.task_id,
            "thread_id": self.thread_id,
            "started_at": self.started_at,
            "elapsed_ms": round((time.monotonic() - self._started_mono) * 1000.0, 2),
            "span_count": len(self._spans),
            "event_count": len(self._events),
            "spans": [span.to_dict() for span in self._spans],
            "events": list(self._events),
        }
