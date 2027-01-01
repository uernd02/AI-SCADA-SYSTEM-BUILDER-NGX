"""SQLite Working, Episodic, Preview & Trace Memory Store.

Implements `MemoryStorePort` using Python's stdlib `sqlite3` in WAL mode with
re-entrant thread locking and transactional `with self._conn:` rollback safety.
Persists:
- `threads`: conversation threads linked to project_id / scene_id
- `messages`: ordered chat history per thread
- `episodic_notes`: project preferences & past lessons with FTS5 + escaped LIKE recall
- `previews`: serialized `PreviewBundle` snapshots with lifecycle status updates
- `traces`: serialized execution traces keyed by `task_id`

All text keys and values are recursively passed through `redact_secrets()` prior to
persistence so raw API keys or bearer tokens are never written to SQLite.
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any, Literal

from ..domain.contracts import (
    ChatMessage,
    PreviewBundle,
    generate_auto_thread_title,
    is_placeholder_thread_title,
    utc_now_iso,
)
from ..domain.policies import redact_secrets

PreviewStatus = Literal["staged", "applied", "saved_library", "saved_template", "discarded"]

_MAX_THREAD_TITLE_LEN = 120

_THREAD_SELECT_SQL = """
SELECT
    t.thread_id,
    t.title,
    t.project_id,
    t.scene_id,
    t.is_pinned,
    t.created_at,
    t.updated_at,
    (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.thread_id) AS message_count,
    (
        SELECT p.preview_id
        FROM previews p
        WHERE p.thread_id = t.thread_id
        ORDER BY p.updated_at DESC, p.rowid DESC
        LIMIT 1
    ) AS latest_preview_id
FROM threads t
"""


def _row_to_thread_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "thread_id": row["thread_id"],
        "title": row["title"],
        "project_id": row["project_id"],
        "scene_id": row["scene_id"],
        "is_pinned": bool(row["is_pinned"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "message_count": int(row["message_count"] or 0),
        "latest_preview_id": row["latest_preview_id"],
    }


def _redact_recursive(value: Any) -> Any:
    """Recursively redact secrets from nested JSON-compatible keys and values."""
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [_redact_recursive(item) for item in value]
    if isinstance(value, tuple):
        return [_redact_recursive(item) for item in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k)): _redact_recursive(v) for k, v in value.items()}
    return value


def _normalize_optional_id(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = str(value).strip()
    return stripped or None


def _escape_like(text: str) -> str:
    """Escape SQLite LIKE wildcards using backslash escape char."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _sanitize_fts_query(query: str) -> str:
    """Convert arbitrary user text into a safe FTS5 OR prefix query."""
    tokens = re.findall(r"[A-Za-z0-9_]+", query or "")
    if not tokens:
        return ""
    unique_tokens: list[str] = []
    seen: set[str] = set()
    for tok in tokens:
        low = tok.lower()
        if low not in seen:
            seen.add(low)
            unique_tokens.append(f'"{tok}"*')
    return " OR ".join(unique_tokens[:12])


class SqliteMemoryStore:
    """Thread-safe SQLite (WAL mode) implementation of `MemoryStorePort`."""

    def __init__(self, db_path: str | Path) -> None:
        self._db_path_str = str(db_path)
        self._is_memory = self._db_path_str == ":memory:"
        if not self._is_memory:
            path_obj = Path(self._db_path_str)
            path_obj.parent.mkdir(parents=True, exist_ok=True)
            self._db_path_str = str(path_obj.resolve())

        self._lock = threading.RLock()
        self._conn = sqlite3.connect(
            self._db_path_str,
            check_same_thread=False,
            timeout=15.0,
        )
        self._conn.row_factory = sqlite3.Row
        self._fts_enabled = False
        self._init_db()

    @property
    def db_path(self) -> str:
        return self._db_path_str

    @property
    def fts_enabled(self) -> bool:
        return self._fts_enabled

    def _init_db(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            if not self._is_memory:
                cur.execute("PRAGMA journal_mode=WAL;")
                cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA foreign_keys=ON;")
            cur.execute("PRAGMA busy_timeout=5000;")

            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS threads (
                    thread_id TEXT PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT 'New Conversation',
                    project_id TEXT,
                    scene_id TEXT,
                    is_pinned INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    thread_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    name TEXT,
                    tool_call_id TEXT,
                    tool_calls_json TEXT NOT NULL DEFAULT '[]',
                    timestamp TEXT NOT NULL,
                    FOREIGN KEY (thread_id) REFERENCES threads(thread_id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_messages_thread_id ON messages(thread_id, id);

                CREATE TABLE IF NOT EXISTS episodic_notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT,
                    project_scope TEXT NOT NULL DEFAULT '',
                    note_key TEXT NOT NULL,
                    content TEXT NOT NULL,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(project_scope, note_key)
                );
                CREATE INDEX IF NOT EXISTS idx_episodic_project ON episodic_notes(project_id, updated_at);

                CREATE TABLE IF NOT EXISTS previews (
                    preview_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    task_id TEXT NOT NULL,
                    project_id TEXT,
                    scene_id TEXT,
                    title TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    status TEXT NOT NULL,
                    bundle_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_previews_thread ON previews(thread_id, updated_at);

                CREATE TABLE IF NOT EXISTS traces (
                    task_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    trace_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_traces_thread ON traces(thread_id, updated_at);
                """
            )

            # Idempotent migration for legacy SQLite files missing `is_pinned`
            thread_cols = {
                row["name"] for row in cur.execute("PRAGMA table_info(threads)").fetchall()
            }
            if "is_pinned" not in thread_cols:
                with self._conn:
                    self._conn.execute(
                        "ALTER TABLE threads ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0"
                    )

            with self._conn:
                self._conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_threads_pinned_updated "
                    "ON threads(is_pinned DESC, updated_at DESC)"
                )
                self._conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_threads_project_pinned "
                    "ON threads(project_id, is_pinned DESC, updated_at DESC)"
                )

            try:
                with self._conn:
                    self._conn.execute(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS episodic_notes_fts
                        USING fts5(
                            note_key,
                            content,
                            content='episodic_notes',
                            content_rowid='id'
                        );
                        """
                    )
                self._fts_enabled = True
            except sqlite3.OperationalError:
                self._fts_enabled = False

    # ------------------------------------------------------------------
    # Threads & Chat Messages (Working Memory)
    # ------------------------------------------------------------------

    def _fetch_thread_unlocked(self, thread_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            f"{_THREAD_SELECT_SQL} WHERE t.thread_id = ?",
            (thread_id,),
        ).fetchone()
        return _row_to_thread_dict(row) if row is not None else None

    def upsert_thread(
        self,
        thread_id: str,
        *,
        title: str | None = None,
        project_id: str | None = None,
        scene_id: str | None = None,
        is_pinned: bool | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        clean_title = (
            re.sub(r"\s+", " ", redact_secrets(title)).strip()[:_MAX_THREAD_TITLE_LEN]
            if title is not None
            else None
        )
        if clean_title == "":
            clean_title = None
        norm_project = _normalize_optional_id(project_id)
        norm_scene = _normalize_optional_id(scene_id)

        with self._lock:
            with self._conn:
                existing = self._conn.execute(
                    "SELECT thread_id, title, project_id, scene_id, is_pinned, created_at, updated_at "
                    "FROM threads WHERE thread_id = ?",
                    (thread_id,),
                ).fetchone()
                if existing is None:
                    final_title = clean_title or "New Conversation"
                    final_pinned = 1 if is_pinned else 0
                    self._conn.execute(
                        """
                        INSERT INTO threads (
                            thread_id, title, project_id, scene_id, is_pinned, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (thread_id, final_title, norm_project, norm_scene, final_pinned, now, now),
                    )
                else:
                    # Preserve user-renamed title and is_pinned unless explicitly overwritten
                    final_title = clean_title if clean_title is not None else existing["title"]
                    final_project = norm_project if project_id is not None else existing["project_id"]
                    final_scene = norm_scene if scene_id is not None else existing["scene_id"]
                    final_pinned = (1 if is_pinned else 0) if is_pinned is not None else int(existing["is_pinned"] or 0)
                    self._conn.execute(
                        """
                        UPDATE threads
                        SET title = ?, project_id = ?, scene_id = ?, is_pinned = ?, updated_at = ?
                        WHERE thread_id = ?
                        """,
                        (final_title, final_project, final_scene, final_pinned, now, thread_id),
                    )
            fetched = self._fetch_thread_unlocked(thread_id)
            assert fetched is not None
            return fetched

    def get_thread(self, thread_id: str) -> dict[str, Any] | None:
        with self._lock:
            return self._fetch_thread_unlocked(thread_id)

    def update_thread(
        self,
        thread_id: str,
        *,
        title: str | None = None,
        is_pinned: bool | None = None,
    ) -> dict[str, Any] | None:
        """Rename and/or pin/unpin a thread with strict title validation and secret redaction."""
        clean_title: str | None = None
        if title is not None:
            clean_title = re.sub(r"\s+", " ", redact_secrets(str(title))).strip()
            if not clean_title:
                raise ValueError("Thread title must not be empty.")
            if len(clean_title) > _MAX_THREAD_TITLE_LEN:
                raise ValueError(f"Thread title must be at most {_MAX_THREAD_TITLE_LEN} characters.")

        with self._lock:
            with self._conn:
                existing = self._conn.execute(
                    "SELECT thread_id, title, is_pinned, updated_at FROM threads WHERE thread_id = ?",
                    (thread_id,),
                ).fetchone()
                if existing is None:
                    return None

                final_title = clean_title if clean_title is not None else existing["title"]
                final_pinned = (
                    (1 if is_pinned else 0)
                    if is_pinned is not None
                    else int(existing["is_pinned"] or 0)
                )
                # Update timestamp on rename; preserve chronological timestamp on pure pin/unpin
                final_updated = utc_now_iso() if clean_title is not None else existing["updated_at"]
                self._conn.execute(
                    """
                    UPDATE threads
                    SET title = ?, is_pinned = ?, updated_at = ?
                    WHERE thread_id = ?
                    """,
                    (final_title, final_pinned, final_updated, thread_id),
                )
            return self._fetch_thread_unlocked(thread_id)

    def delete_thread(self, thread_id: str) -> bool:
        """Delete thread along with its messages, previews, and traces atomically."""
        with self._lock:
            with self._conn:
                existing = self._conn.execute(
                    "SELECT 1 FROM threads WHERE thread_id = ?",
                    (thread_id,),
                ).fetchone()
                if existing is None:
                    return False
                self._conn.execute("DELETE FROM messages WHERE thread_id = ?", (thread_id,))
                self._conn.execute("DELETE FROM previews WHERE thread_id = ?", (thread_id,))
                self._conn.execute("DELETE FROM traces WHERE thread_id = ?", (thread_id,))
                cur = self._conn.execute("DELETE FROM threads WHERE thread_id = ?", (thread_id,))
                return cur.rowcount > 0

    def save_message(self, thread_id: str, message: ChatMessage) -> None:
        now = utc_now_iso()
        safe_content = redact_secrets(message.content)
        safe_tool_calls = _redact_recursive(message.tool_calls)
        timestamp = message.timestamp or now

        with self._lock:
            with self._conn:
                existing = self._conn.execute(
                    "SELECT thread_id, title FROM threads WHERE thread_id = ?",
                    (thread_id,),
                ).fetchone()
                if existing is None:
                    auto_title = (
                        generate_auto_thread_title(safe_content)
                        if message.role == "user" and safe_content.strip()
                        else "New Conversation"
                    )
                    self._conn.execute(
                        """
                        INSERT INTO threads (
                            thread_id, title, project_id, scene_id, is_pinned, created_at, updated_at
                        ) VALUES (?, ?, NULL, NULL, 0, ?, ?)
                        """,
                        (thread_id, auto_title, now, now),
                    )
                else:
                    new_title = existing["title"]
                    if (
                        is_placeholder_thread_title(new_title)
                        and message.role == "user"
                        and safe_content.strip()
                    ):
                        new_title = generate_auto_thread_title(safe_content)
                    self._conn.execute(
                        "UPDATE threads SET title = ?, updated_at = ? WHERE thread_id = ?",
                        (new_title, now, thread_id),
                    )

                self._conn.execute(
                    """
                    INSERT INTO messages (thread_id, role, content, name, tool_call_id, tool_calls_json, timestamp)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        thread_id,
                        message.role,
                        safe_content,
                        redact_secrets(message.name) if message.name else None,
                        message.tool_call_id,
                        json.dumps(safe_tool_calls, ensure_ascii=False),
                        timestamp,
                    ),
                )

    def get_thread_messages(self, thread_id: str, limit: int = 50) -> list[ChatMessage]:
        effective_limit = max(1, int(limit))
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT role, content, name, tool_call_id, tool_calls_json, timestamp
                FROM (
                    SELECT id, role, content, name, tool_call_id, tool_calls_json, timestamp
                    FROM messages
                    WHERE thread_id = ?
                    ORDER BY id DESC
                    LIMIT ?
                ) sub
                ORDER BY id ASC
                """,
                (thread_id, effective_limit),
            ).fetchall()

        messages: list[ChatMessage] = []
        for row in rows:
            tool_calls = json.loads(row["tool_calls_json"]) if row["tool_calls_json"] else []
            messages.append(
                ChatMessage(
                    role=row["role"],
                    content=row["content"],
                    name=row["name"],
                    tool_call_id=row["tool_call_id"],
                    tool_calls=tool_calls,
                    timestamp=row["timestamp"],
                )
            )
        return messages

    def list_threads(
        self,
        limit: int = 50,
        project_id: str | None = None,
    ) -> list[dict[str, Any]]:
        effective_limit = max(1, int(limit))
        norm_project = _normalize_optional_id(project_id)
        with self._lock:
            if norm_project is not None:
                rows = self._conn.execute(
                    f"""
                    {_THREAD_SELECT_SQL}
                    WHERE t.project_id = ?
                    ORDER BY t.is_pinned DESC, t.updated_at DESC, t.rowid DESC
                    LIMIT ?
                    """,
                    (norm_project, effective_limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    f"""
                    {_THREAD_SELECT_SQL}
                    ORDER BY t.is_pinned DESC, t.updated_at DESC, t.rowid DESC
                    LIMIT ?
                    """,
                    (effective_limit,),
                ).fetchall()
        return [_row_to_thread_dict(row) for row in rows]

    # ------------------------------------------------------------------
    # Episodic Memory (Preferences & Past Engineering Lessons)
    # ------------------------------------------------------------------

    def save_episodic_note(
        self,
        project_id: str | None,
        key: str,
        content: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        now = utc_now_iso()
        norm_project = _normalize_optional_id(project_id)
        scope = norm_project or ""
        safe_key = redact_secrets(key).strip()
        safe_content = redact_secrets(content)
        safe_metadata = _redact_recursive(metadata or {})
        meta_json = json.dumps(safe_metadata, ensure_ascii=False)

        with self._lock:
            with self._conn:
                existing = self._conn.execute(
                    "SELECT id, note_key, content FROM episodic_notes WHERE project_scope = ? AND note_key = ?",
                    (scope, safe_key),
                ).fetchone()

                if existing is None:
                    cur = self._conn.execute(
                        """
                        INSERT INTO episodic_notes (
                            project_id, project_scope, note_key, content, metadata_json, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (norm_project, scope, safe_key, safe_content, meta_json, now, now),
                    )
                    row_id = cur.lastrowid
                    if self._fts_enabled and row_id is not None:
                        self._conn.execute(
                            "INSERT INTO episodic_notes_fts(rowid, note_key, content) VALUES (?, ?, ?)",
                            (row_id, safe_key, safe_content),
                        )
                else:
                    row_id = existing["id"]
                    if self._fts_enabled:
                        self._conn.execute(
                            "INSERT INTO episodic_notes_fts(episodic_notes_fts, rowid, note_key, content) "
                            "VALUES('delete', ?, ?, ?)",
                            (row_id, existing["note_key"], existing["content"]),
                        )
                    self._conn.execute(
                        """
                        UPDATE episodic_notes
                        SET content = ?, metadata_json = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (safe_content, meta_json, now, row_id),
                    )
                    if self._fts_enabled:
                        self._conn.execute(
                            "INSERT INTO episodic_notes_fts(rowid, note_key, content) VALUES (?, ?, ?)",
                            (row_id, safe_key, safe_content),
                        )

    def recall_episodic(
        self,
        query: str,
        project_id: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        effective_limit = max(1, int(limit))
        norm_project = _normalize_optional_id(project_id)
        clean_query = (query or "").strip()

        with self._lock:
            rows: list[sqlite3.Row] = []

            if not clean_query:
                if norm_project is not None:
                    rows = self._conn.execute(
                        """
                        SELECT id, project_id, note_key, content, metadata_json, created_at, updated_at
                        FROM episodic_notes
                        WHERE project_id = ? OR project_id IS NULL
                        ORDER BY updated_at DESC
                        LIMIT ?
                        """,
                        (norm_project, effective_limit),
                    ).fetchall()
                else:
                    rows = self._conn.execute(
                        """
                        SELECT id, project_id, note_key, content, metadata_json, created_at, updated_at
                        FROM episodic_notes
                        ORDER BY updated_at DESC
                        LIMIT ?
                        """,
                        (effective_limit,),
                    ).fetchall()
            else:
                fts_expr = _sanitize_fts_query(clean_query)
                if self._fts_enabled and fts_expr:
                    try:
                        if norm_project is not None:
                            rows = self._conn.execute(
                                """
                                SELECT n.id, n.project_id, n.note_key, n.content, n.metadata_json,
                                       n.created_at, n.updated_at
                                FROM episodic_notes n
                                JOIN episodic_notes_fts f ON f.rowid = n.id
                                WHERE episodic_notes_fts MATCH ?
                                  AND (n.project_id = ? OR n.project_id IS NULL)
                                ORDER BY bm25(episodic_notes_fts), n.updated_at DESC
                                LIMIT ?
                                """,
                                (fts_expr, norm_project, effective_limit),
                            ).fetchall()
                        else:
                            rows = self._conn.execute(
                                """
                                SELECT n.id, n.project_id, n.note_key, n.content, n.metadata_json,
                                       n.created_at, n.updated_at
                                FROM episodic_notes n
                                JOIN episodic_notes_fts f ON f.rowid = n.id
                                WHERE episodic_notes_fts MATCH ?
                                ORDER BY bm25(episodic_notes_fts), n.updated_at DESC
                                LIMIT ?
                                """,
                                (fts_expr, effective_limit),
                            ).fetchall()
                    except sqlite3.OperationalError:
                        rows = []

                if not rows:
                    like_pat = f"%{_escape_like(clean_query)}%"
                    if norm_project is not None:
                        rows = self._conn.execute(
                            """
                            SELECT id, project_id, note_key, content, metadata_json, created_at, updated_at
                            FROM episodic_notes
                            WHERE (note_key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
                              AND (project_id = ? OR project_id IS NULL)
                            ORDER BY updated_at DESC
                            LIMIT ?
                            """,
                            (like_pat, like_pat, norm_project, effective_limit),
                        ).fetchall()
                    else:
                        rows = self._conn.execute(
                            """
                            SELECT id, project_id, note_key, content, metadata_json, created_at, updated_at
                            FROM episodic_notes
                            WHERE note_key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\'
                            ORDER BY updated_at DESC
                            LIMIT ?
                            """,
                            (like_pat, like_pat, effective_limit),
                        ).fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            results.append(
                {
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "key": row["note_key"],
                    "content": row["content"],
                    "metadata": json.loads(row["metadata_json"]) if row["metadata_json"] else {},
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                }
            )
        return results

    # ------------------------------------------------------------------
    # Staged Previews (Non-Destructive Artifact Memory)
    # ------------------------------------------------------------------

    def save_preview(self, preview: PreviewBundle) -> None:
        now = utc_now_iso()
        norm_project = _normalize_optional_id(preview.project_id)
        norm_scene = _normalize_optional_id(preview.scene_id)
        updated_preview = preview.model_copy(
            update={
                "project_id": norm_project,
                "scene_id": norm_scene,
                "updated_at": now,
            }
        )
        bundle_dict = _redact_recursive(updated_preview.model_dump(mode="json"))
        bundle_json = json.dumps(bundle_dict, ensure_ascii=False)

        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO previews (
                        preview_id, thread_id, task_id, project_id, scene_id,
                        title, kind, status, bundle_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(preview_id) DO UPDATE SET
                        thread_id = excluded.thread_id,
                        task_id = excluded.task_id,
                        project_id = excluded.project_id,
                        scene_id = excluded.scene_id,
                        title = excluded.title,
                        kind = excluded.kind,
                        status = excluded.status,
                        bundle_json = excluded.bundle_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        updated_preview.preview_id,
                        updated_preview.thread_id,
                        updated_preview.task_id,
                        norm_project,
                        norm_scene,
                        redact_secrets(updated_preview.title),
                        updated_preview.kind,
                        updated_preview.status,
                        bundle_json,
                        updated_preview.created_at,
                        now,
                    ),
                )

    def get_preview(self, preview_id: str) -> PreviewBundle | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT bundle_json FROM previews WHERE preview_id = ?",
                (preview_id,),
            ).fetchone()
        if row is None:
            return None
        return PreviewBundle.model_validate_json(row["bundle_json"])

    def list_previews(self, thread_id: str | None = None, limit: int = 50) -> list[PreviewBundle]:
        effective_limit = max(1, int(limit))
        with self._lock:
            if thread_id is not None:
                rows = self._conn.execute(
                    """
                    SELECT bundle_json
                    FROM previews
                    WHERE thread_id = ?
                    ORDER BY updated_at DESC
                    LIMIT ?
                    """,
                    (thread_id, effective_limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT bundle_json
                    FROM previews
                    ORDER BY updated_at DESC
                    LIMIT ?
                    """,
                    (effective_limit,),
                ).fetchall()
        return [PreviewBundle.model_validate_json(row["bundle_json"]) for row in rows]

    def update_preview_status(
        self,
        preview_id: str,
        status: PreviewStatus,
    ) -> PreviewBundle | None:
        with self._lock:
            existing = self.get_preview(preview_id)
            if existing is None:
                return None
            updated = existing.model_copy(update={"status": status, "updated_at": utc_now_iso()})
            self.save_preview(updated)
            return updated

    # ------------------------------------------------------------------
    # Execution Traces
    # ------------------------------------------------------------------

    def save_trace(self, task_id: str, thread_id: str, trace: dict[str, Any]) -> None:
        now = utc_now_iso()
        safe_trace = _redact_recursive(trace)
        trace_json = json.dumps(safe_trace, ensure_ascii=False)
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO traces (task_id, thread_id, trace_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(task_id) DO UPDATE SET
                        thread_id = excluded.thread_id,
                        trace_json = excluded.trace_json,
                        updated_at = excluded.updated_at
                    """,
                    (task_id, thread_id, trace_json, now, now),
                )

    def get_trace(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT task_id, thread_id, trace_json, created_at, updated_at FROM traces WHERE task_id = ?",
                (task_id,),
            ).fetchone()
        if row is None:
            return None
        payload = json.loads(row["trace_json"])
        if isinstance(payload, dict):
            payload.setdefault("task_id", row["task_id"])
            payload.setdefault("thread_id", row["thread_id"])
            payload.setdefault("created_at", row["created_at"])
            payload.setdefault("updated_at", row["updated_at"])
        return payload

    def close(self) -> None:
        with self._lock:
            self._conn.close()
