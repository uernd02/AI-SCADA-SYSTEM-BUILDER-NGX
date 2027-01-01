"""LangGraph Checkpointer Factories — SQLite persistent checkpoints with serialized WAL initialization."""

from __future__ import annotations

import asyncio
import sqlite3
import weakref
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

import aiosqlite
from langgraph.checkpoint.memory import MemorySaver
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

_LOOP_LOCKS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = weakref.WeakKeyDictionary()
_INITIALIZED_DBS: set[str] = set()


def _get_init_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _LOOP_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _LOOP_LOCKS[loop] = lock
    return lock


def create_checkpointer(sqlite_path: str | Path | None = None) -> SqliteSaver | MemorySaver:
    """Create a synchronous LangGraph checkpointer (`SqliteSaver` or `MemorySaver` for `:memory:`)."""
    if sqlite_path is None or str(sqlite_path).strip() in {"", ":memory:"}:
        return MemorySaver()

    path = Path(sqlite_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    resolved = str(path.resolve())
    conn = sqlite3.connect(resolved, check_same_thread=False, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=30000;")
    saver = SqliteSaver(conn)
    saver.setup()
    _INITIALIZED_DBS.add(resolved)
    return saver


@asynccontextmanager
async def open_async_checkpointer(
    sqlite_path: str | Path | None = None,
) -> AsyncIterator[AsyncSqliteSaver | MemorySaver]:
    """Async context manager yielding `AsyncSqliteSaver` with serialized one-time WAL/DDL init."""
    if sqlite_path is None or str(sqlite_path).strip() in {"", ":memory:"}:
        yield MemorySaver()
        return

    path = Path(sqlite_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    resolved = str(path.resolve())

    conn = await aiosqlite.connect(resolved, timeout=30.0)
    try:
        await conn.execute("PRAGMA busy_timeout=30000;")
        saver = AsyncSqliteSaver(conn)

        if resolved not in _INITIALIZED_DBS:
            async with _get_init_lock():
                if resolved not in _INITIALIZED_DBS:
                    await conn.execute("PRAGMA journal_mode=WAL;")
                    await conn.execute("PRAGMA synchronous=NORMAL;")
                    await conn.commit()
                    await saver.setup()
                    _INITIALIZED_DBS.add(resolved)
        else:
            # Mark saver as already set up so concurrent runs skip redundant DDL locks
            saver.is_setup = True

        yield saver
    finally:
        await conn.close()


def close_checkpointer(checkpointer: Any) -> None:
    """Safely close underlying sqlite3 connection on a synchronous `SqliteSaver`."""
    conn = getattr(checkpointer, "conn", None)
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass
