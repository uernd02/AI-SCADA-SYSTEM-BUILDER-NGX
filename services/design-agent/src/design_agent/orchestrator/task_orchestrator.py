"""Non-Blocking Multi-Chat Task Orchestrator.

Manages concurrent independent chat threads using bounded `asyncio.Task` execution
(gated by an `asyncio.Semaphore`), bounded SSE pub/sub queues with keepalive support,
per-task timeout enforcement, collision-proof task IDs, and bounded in-memory retention.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, AsyncIterator

from ..domain.contracts import (
    AgentEvent,
    InboundEnvelope,
    TaskStatus,
    generate_auto_thread_title,
    is_placeholder_thread_title,
    new_id,
    utc_now_iso,
)
from ..domain.policies import redact_secrets
from ..graph.design_graph import DesignGraphEngine

_TERMINAL_STATUSES = frozenset(
    {
        TaskStatus.PREVIEW_READY.value,
        TaskStatus.COMPLETED.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    }
)

_SUBSCRIBER_QUEUE_MAXSIZE = 256


def _safe_queue_put(queue: asyncio.Queue[AgentEvent | None], item: AgentEvent | None) -> None:
    """Enqueue an event or sentinel onto a bounded queue without blocking or raising QueueFull."""
    try:
        queue.put_nowait(item)
    except asyncio.QueueFull:
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            queue.put_nowait(item)
        except asyncio.QueueFull:
            pass


@dataclass
class _ManagedTask:
    task_id: str
    thread_id: str
    prompt: str
    actor: dict[str, Any]
    thread_title: str | None = None
    status: str = TaskStatus.QUEUED.value
    created_at: str = field(default_factory=utc_now_iso)
    started_at: str | None = None
    completed_at: str | None = None
    preview_id: str | None = None
    score: float | None = None
    route_id: str | None = None
    error: str | None = None
    result: dict[str, Any] | None = None
    events: list[AgentEvent] = field(default_factory=list)
    subscribers: list[asyncio.Queue[AgentEvent | None]] = field(default_factory=list)
    asyncio_task: asyncio.Task[Any] | None = None

    def to_status_dict(self) -> dict[str, Any]:
        return {
            "task_id": self.task_id,
            "thread_id": self.thread_id,
            "thread_title": self.thread_title,
            "prompt": redact_secrets(self.prompt),
            "actor": self.actor,
            "status": self.status,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
            "preview_id": self.preview_id,
            "score": self.score,
            "route_id": self.route_id,
            "error": self.error,
            "event_count": len(self.events),
        }


class TaskOrchestrator:
    """Runs independent multi-chat DesignGraphEngine tasks concurrently with live SSE streaming."""

    def __init__(
        self,
        graph_engine: DesignGraphEngine,
        *,
        max_concurrent_tasks: int = 8,
        task_timeout_seconds: float = 240.0,
        max_retained_tasks: int = 200,
    ) -> None:
        self.graph_engine = graph_engine
        self.max_concurrent_tasks = max(1, int(max_concurrent_tasks))
        self.task_timeout_seconds = max(1.0, float(task_timeout_seconds))
        self.max_retained_tasks = max(10, int(max_retained_tasks))
        self._semaphore = asyncio.Semaphore(self.max_concurrent_tasks)
        self._tasks: dict[str, _ManagedTask] = {}

    def _prune_old_terminal_tasks(self) -> None:
        """Cap in-memory `_tasks` dictionary by evicting oldest terminal entries beyond limit."""
        if len(self._tasks) <= self.max_retained_tasks:
            return
        terminal = [
            rec
            for rec in self._tasks.values()
            if rec.status in _TERMINAL_STATUSES and not rec.subscribers
        ]
        terminal.sort(key=lambda r: r.completed_at or r.created_at)
        excess = len(self._tasks) - self.max_retained_tasks
        for rec in terminal[:excess]:
            self._tasks.pop(rec.task_id, None)

    async def _publish(self, record: _ManagedTask, event: AgentEvent) -> None:
        record.events.append(event)
        for queue in list(record.subscribers):
            _safe_queue_put(queue, event)

    def _close_subscribers(self, record: _ManagedTask) -> None:
        for queue in list(record.subscribers):
            _safe_queue_put(queue, None)

    def submit_task(self, envelope: InboundEnvelope) -> dict[str, Any]:
        """Submit a task asynchronously and return immediately (non-blocking across chats).

        Guarantees collision-free task IDs: if `envelope.task_id` already exists, a fresh
        unique `task_id` is allocated so an existing/in-flight task is never overwritten.
        """
        effective_envelope = envelope
        if effective_envelope.task_id in self._tasks:
            fresh_id = new_id("tsk")
            while fresh_id in self._tasks:
                fresh_id = new_id("tsk")
            effective_envelope = effective_envelope.model_copy(update={"task_id": fresh_id})

        self._prune_old_terminal_tasks()

        # Auto-title new or placeholder-titled threads immediately on first prompt,
        # while preserving any user-renamed title and pin state.
        thread_title: str | None = None
        memory = getattr(self.graph_engine, "memory", None)
        if memory is not None:
            existing_thread = (
                memory.get_thread(effective_envelope.thread_id)
                if hasattr(memory, "get_thread")
                else None
            )
            if existing_thread is None or is_placeholder_thread_title(existing_thread.get("title")):
                auto_title = generate_auto_thread_title(effective_envelope.prompt)
                persisted = memory.upsert_thread(
                    effective_envelope.thread_id,
                    title=auto_title,
                    project_id=effective_envelope.actor.project_id,
                    scene_id=effective_envelope.actor.scene_id,
                )
            else:
                persisted = memory.upsert_thread(
                    effective_envelope.thread_id,
                    project_id=effective_envelope.actor.project_id,
                    scene_id=effective_envelope.actor.scene_id,
                )
            if isinstance(persisted, dict):
                raw_title = persisted.get("title")
                if isinstance(raw_title, str) and raw_title.strip():
                    thread_title = raw_title
        if not thread_title:
            thread_title = generate_auto_thread_title(effective_envelope.prompt)

        record = _ManagedTask(
            task_id=effective_envelope.task_id,
            thread_id=effective_envelope.thread_id,
            prompt=redact_secrets(effective_envelope.prompt),
            actor=effective_envelope.actor.model_dump(mode="json"),
            thread_title=thread_title,
            status=TaskStatus.QUEUED.value,
        )
        self._tasks[effective_envelope.task_id] = record
        record.asyncio_task = asyncio.create_task(
            self._execute_task(record, effective_envelope),
            name=f"design-task-{effective_envelope.task_id}",
        )
        return record.to_status_dict()

    async def _execute_task(self, record: _ManagedTask, envelope: InboundEnvelope) -> None:
        async def _emit_cb(event: AgentEvent) -> None:
            await self._publish(record, event)

        try:
            async with self._semaphore:
                if record.status == TaskStatus.CANCELLED.value:
                    return
                record.status = TaskStatus.RUNNING.value
                record.started_at = utc_now_iso()
                await self._publish(
                    record,
                    AgentEvent(
                        thread_id=envelope.thread_id,
                        task_id=envelope.task_id,
                        kind="task_started",
                        agent="orchestrator",
                        message=f"Task '{envelope.task_id}' started on thread '{envelope.thread_id}'.",
                    ),
                )

                result = await asyncio.wait_for(
                    self.graph_engine.run(envelope, emit_event=_emit_cb),
                    timeout=self.task_timeout_seconds,
                )
                record.result = result
                record.preview_id = result.get("preview_id")
                scorecard = result.get("scorecard") or {}
                record.score = scorecard.get("total_score")
                route = result.get("route") or {}
                record.route_id = route.get("route_id")
                record.status = str(result.get("status") or TaskStatus.PREVIEW_READY.value)
                record.completed_at = utc_now_iso()

                await self._publish(
                    record,
                    AgentEvent(
                        thread_id=envelope.thread_id,
                        task_id=envelope.task_id,
                        kind="completed",
                        agent="orchestrator",
                        message=f"Task '{envelope.task_id}' finished with status '{record.status}'.",
                        data={
                            "preview_id": record.preview_id,
                            "score": record.score,
                            "status": record.status,
                        },
                    ),
                )
        except asyncio.CancelledError:
            if record.status not in _TERMINAL_STATUSES:
                record.status = TaskStatus.CANCELLED.value
                record.completed_at = utc_now_iso()
                await self._publish(
                    record,
                    AgentEvent(
                        thread_id=envelope.thread_id,
                        task_id=envelope.task_id,
                        kind="error",
                        agent="orchestrator",
                        message=f"Task '{envelope.task_id}' was cancelled.",
                        data={"cancelled": True},
                    ),
                )
            raise
        except asyncio.TimeoutError:
            err_msg = f"Task '{envelope.task_id}' timed out after {self.task_timeout_seconds:.1f}s."
            record.status = TaskStatus.FAILED.value
            record.error = err_msg
            record.completed_at = utc_now_iso()
            await self._publish(
                record,
                AgentEvent(
                    thread_id=envelope.thread_id,
                    task_id=envelope.task_id,
                    kind="error",
                    agent="orchestrator",
                    message=err_msg,
                    data={"error": err_msg, "timeout": True},
                ),
            )
        except Exception as exc:  # noqa: BLE001
            safe_err = redact_secrets(f"{type(exc).__name__}: {exc}")
            record.status = TaskStatus.FAILED.value
            record.error = safe_err
            record.completed_at = utc_now_iso()
            await self._publish(
                record,
                AgentEvent(
                    thread_id=envelope.thread_id,
                    task_id=envelope.task_id,
                    kind="error",
                    agent="orchestrator",
                    message=safe_err,
                    data={"error": safe_err},
                ),
            )
        finally:
            self._close_subscribers(record)
            self._prune_old_terminal_tasks()

    async def wait_for_task(self, task_id: str, timeout: float | None = 120.0) -> dict[str, Any]:
        """Await task completion and return full task status + result."""
        record = self._tasks.get(task_id)
        if record is None:
            raise KeyError(f"Task '{task_id}' not found.")
        if record.asyncio_task is not None and not record.asyncio_task.done():
            try:
                await asyncio.wait_for(asyncio.shield(record.asyncio_task), timeout=timeout)
            except asyncio.CancelledError:
                pass
        data = record.to_status_dict()
        data["result"] = record.result
        return data

    async def subscribe_events(self, task_id: str) -> AsyncIterator[AgentEvent]:
        """Async generator yielding replayed + live `AgentEvent` items."""
        async for item in self.subscribe_events_stream(task_id, keepalive_seconds=None):
            if item is not None:
                yield item

    async def subscribe_events_stream(
        self,
        task_id: str,
        *,
        keepalive_seconds: float | None = 15.0,
    ) -> AsyncIterator[AgentEvent | None]:
        """Async generator yielding `AgentEvent` items, or `None` on keepalive timeout ticks."""
        record = self._tasks.get(task_id)
        if record is None:
            return

        queue: asyncio.Queue[AgentEvent | None] = asyncio.Queue(maxsize=_SUBSCRIBER_QUEUE_MAXSIZE)
        history_snapshot = list(record.events)
        already_terminal = record.status in _TERMINAL_STATUSES
        if not already_terminal:
            record.subscribers.append(queue)

        try:
            seen_ids: set[str] = set()
            for evt in history_snapshot:
                seen_ids.add(evt.event_id)
                yield evt

            if already_terminal:
                return

            while True:
                try:
                    if keepalive_seconds is not None and keepalive_seconds > 0:
                        item = await asyncio.wait_for(queue.get(), timeout=keepalive_seconds)
                    else:
                        item = await queue.get()
                except asyncio.TimeoutError:
                    if record.status in _TERMINAL_STATUSES:
                        break
                    yield None  # Keepalive tick
                    continue

                if item is None:
                    break
                if item.event_id in seen_ids:
                    continue
                seen_ids.add(item.event_id)
                yield item
        finally:
            if queue in record.subscribers:
                record.subscribers.remove(queue)

    def get_task_status(self, task_id: str) -> dict[str, Any] | None:
        record = self._tasks.get(task_id)
        if record is None:
            return None
        payload = record.to_status_dict()
        if record.result is not None:
            payload["result"] = {
                "preview_id": record.preview_id,
                "scorecard": record.result.get("scorecard"),
                "route": record.result.get("route"),
                "hill_climb_history": record.result.get("hill_climb_history"),
                "review_notes": record.result.get("review_notes"),
            }
        return payload

    def list_tasks(self, thread_id: str | None = None) -> list[dict[str, Any]]:
        records = list(self._tasks.values())
        if thread_id is not None:
            records = [r for r in records if r.thread_id == thread_id]
        records.sort(key=lambda r: r.created_at, reverse=True)
        return [r.to_status_dict() for r in records]

    def cancel_task(self, task_id: str) -> dict[str, Any] | None:
        """Cancel a queued/running task without overwriting terminal statuses."""
        record = self._tasks.get(task_id)
        if record is None:
            return None
        if record.status in _TERMINAL_STATUSES:
            return record.to_status_dict()

        record.status = TaskStatus.CANCELLED.value
        record.completed_at = utc_now_iso()
        if record.asyncio_task is not None and not record.asyncio_task.done():
            record.asyncio_task.cancel()
        self._close_subscribers(record)
        return record.to_status_dict()

    def cancel_thread_tasks(self, thread_id: str, *, purge: bool = False) -> int:
        """Cancel all queued/running tasks belonging to `thread_id` and return count cancelled.

        When `purge=True`, also removes all task records (active & terminal) for `thread_id`
        from in-memory `_tasks` so deleted threads can never reappear in `list_tasks()`.
        """
        cancelled = 0
        for record in list(self._tasks.values()):
            if record.thread_id != thread_id:
                continue
            if record.status not in _TERMINAL_STATUSES:
                self.cancel_task(record.task_id)
                cancelled += 1
            if purge:
                self._tasks.pop(record.task_id, None)
        return cancelled

    def purge_thread_tasks(self, thread_id: str) -> int:
        """Cancel any queued/running tasks and remove ALL `_tasks` entries for `thread_id`.

        Returns total number of task entries purged from in-memory state.
        """
        purged = 0
        for task_id, record in list(self._tasks.items()):
            if record.thread_id != thread_id:
                continue
            if record.status not in _TERMINAL_STATUSES:
                self.cancel_task(task_id)
            if self._tasks.pop(task_id, None) is not None:
                purged += 1
        return purged

    async def shutdown(self) -> None:
        pending = [
            r.asyncio_task
            for r in self._tasks.values()
            if r.asyncio_task is not None and not r.asyncio_task.done()
        ]
        for task in pending:
            task.cancel()
        for rec in self._tasks.values():
            self._close_subscribers(rec)
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
