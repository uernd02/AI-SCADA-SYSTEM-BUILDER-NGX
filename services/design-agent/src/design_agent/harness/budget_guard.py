"""Harness Budget Guard — Enforces step, tool-call, timeout, and loop-break limits.

Tracks per-task execution budgets and prevents runaway agent loops by detecting
repeated identical `(tool_name, args_hash)` invocations.
"""

from __future__ import annotations

import hashlib
import json
import time
from collections import Counter
from typing import Any


class BudgetExceededError(RuntimeError):
    """Raised when an execution step or tool call violates harness budget limits."""


def compute_args_hash(args: Any) -> str:
    """Compute a deterministic SHA-256 hex digest for tool arguments."""
    try:
        serialized = json.dumps(args, sort_keys=True, separators=(",", ":"), default=str)
    except TypeError:
        serialized = repr(args)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()[:16]


class BudgetGuard:
    """Per-task execution budget tracker and tool-loop breaker.

    Tracks:
      - `steps` vs `max_steps`
      - `tool_calls` vs `max_tool_calls`
      - `elapsed_seconds` vs `timeout_seconds`
      - Repeated `(tool_name, args_hash)` calls for loop-break detection
    """

    def __init__(
        self,
        *,
        max_steps: int = 24,
        max_tool_calls: int = 40,
        timeout_seconds: float = 240.0,
        max_repeated_tool_calls: int = 3,
        clock: Any | None = None,
    ) -> None:
        if max_steps < 1:
            raise ValueError("max_steps must be >= 1")
        if max_tool_calls < 0:
            raise ValueError("max_tool_calls must be >= 0")
        if timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be > 0")
        if max_repeated_tool_calls < 2:
            raise ValueError("max_repeated_tool_calls must be >= 2")

        self.max_steps: int = int(max_steps)
        self.max_tool_calls: int = int(max_tool_calls)
        self.timeout_seconds: float = float(timeout_seconds)
        self.max_repeated_tool_calls: int = int(max_repeated_tool_calls)

        self._clock = clock or time.monotonic
        self._started_at: float = float(self._clock())

        self.steps: int = 0
        self.tool_calls: int = 0
        self._tool_call_counts: Counter[tuple[str, str]] = Counter()
        self._loop_breaks: list[dict[str, Any]] = []
        self._step_history: list[str] = []

    @property
    def elapsed_seconds(self) -> float:
        """Wall-clock monotonic seconds elapsed since guard creation."""
        return max(0.0, float(self._clock()) - self._started_at)

    @property
    def remaining_steps(self) -> int:
        return max(0, self.max_steps - self.steps)

    @property
    def remaining_tool_calls(self) -> int:
        return max(0, self.max_tool_calls - self.tool_calls)

    @property
    def remaining_seconds(self) -> float:
        return max(0.0, self.timeout_seconds - self.elapsed_seconds)

    def check_budget(self) -> tuple[bool, str]:
        """Check whether current step, tool-call, and timeout totals remain within bounds."""
        elapsed = self.elapsed_seconds
        if elapsed >= self.timeout_seconds:
            return (
                False,
                f"Task timeout exceeded: {elapsed:.2f}s >= {self.timeout_seconds:.2f}s",
            )
        if self.steps > self.max_steps:
            return (
                False,
                f"Max graph steps exceeded: {self.steps}/{self.max_steps}",
            )
        if self.tool_calls > self.max_tool_calls:
            return (
                False,
                f"Max tool calls exceeded: {self.tool_calls}/{self.max_tool_calls}",
            )
        return True, "ok"

    def check_tool_loop(
        self,
        tool_name: str,
        args_hash: str,
        *,
        record: bool = True,
    ) -> tuple[bool, str]:
        """Detect repeated identical `(tool_name, args_hash)` calls.

        Returns:
            `(True, "ok")` if safe to execute.
            `(False, reason)` if the same tool+args signature has reached
            `max_repeated_tool_calls` (loop-break triggered).
        """
        key = (tool_name.strip(), str(args_hash).strip())
        next_count = self._tool_call_counts[key] + 1
        if record:
            self._tool_call_counts[key] = next_count

        if next_count >= self.max_repeated_tool_calls:
            reason = (
                f"Tool loop detected: '{key[0]}' invoked {next_count} times with "
                f"identical args_hash '{key[1]}' (limit={self.max_repeated_tool_calls})."
            )
            if record:
                self._loop_breaks.append(
                    {
                        "tool_name": key[0],
                        "args_hash": key[1],
                        "count": next_count,
                        "elapsed_seconds": round(self.elapsed_seconds, 3),
                    }
                )
            return False, reason
        return True, "ok"

    def record_step(self, step_name: str = "") -> tuple[bool, str]:
        """Consume one execution step and verify timeout & step budget."""
        elapsed = self.elapsed_seconds
        if elapsed >= self.timeout_seconds:
            return (
                False,
                f"Task timeout exceeded before step '{step_name}': "
                f"{elapsed:.2f}s >= {self.timeout_seconds:.2f}s",
            )
        if self.steps + 1 > self.max_steps:
            return (
                False,
                f"Max graph steps exceeded at step '{step_name}': "
                f"{self.steps}/{self.max_steps}",
            )
        self.steps += 1
        if step_name:
            self._step_history.append(step_name)
        return True, "ok"

    def record_tool_call(
        self,
        tool_name: str,
        args_hash: str | None = None,
    ) -> tuple[bool, str]:
        """Consume one tool call and enforce timeout, count, and loop-break limits."""
        elapsed = self.elapsed_seconds
        if elapsed >= self.timeout_seconds:
            return (
                False,
                f"Task timeout exceeded before tool '{tool_name}': "
                f"{elapsed:.2f}s >= {self.timeout_seconds:.2f}s",
            )
        if self.tool_calls + 1 > self.max_tool_calls:
            return (
                False,
                f"Max tool calls exceeded before tool '{tool_name}': "
                f"{self.tool_calls}/{self.max_tool_calls}",
            )
        if args_hash is not None:
            loop_ok, loop_reason = self.check_tool_loop(tool_name, args_hash, record=True)
            if not loop_ok:
                return False, loop_reason

        self.tool_calls += 1
        return True, "ok"

    def snapshot(self) -> dict[str, Any]:
        """Return a JSON-serializable telemetry snapshot of current budget usage."""
        ok, reason = self.check_budget()
        return {
            "steps": self.steps,
            "max_steps": self.max_steps,
            "tool_calls": self.tool_calls,
            "max_tool_calls": self.max_tool_calls,
            "elapsed_seconds": round(self.elapsed_seconds, 3),
            "timeout_seconds": self.timeout_seconds,
            "max_repeated_tool_calls": self.max_repeated_tool_calls,
            "loop_breaks": list(self._loop_breaks),
            "within_budget": ok,
            "status_reason": reason,
        }
