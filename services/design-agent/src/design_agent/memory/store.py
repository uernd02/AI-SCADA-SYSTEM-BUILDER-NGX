"""Unified MemoryManager Facade.

Combines four memory tiers behind a single clean interface for the orchestrator,
graph nodes, and agent swarm:
1. Working Memory (threads & recent chat messages in SQLite)
2. Episodic Memory (project preferences & past lessons in SQLite + Vector index)
3. Semantic Memory (Qdrant / Hybrid vector collections for device catalogs, patterns & manuals)
4. Artifact & Trace Memory (staged `PreviewBundle` records & task execution traces)
"""

from __future__ import annotations

from typing import Any, Literal

from ..domain.contracts import ChatMessage, PreviewBundle
from ..ports.memory_port import MemoryStorePort, VectorStorePort

PreviewStatus = Literal["staged", "applied", "saved_library", "saved_template", "discarded"]

EPISODIC_VECTOR_COLLECTION = "episodic_memory"
DEFAULT_SEMANTIC_COLLECTION = "scada_knowledge"


class MemoryManager:
    """Unified facade combining `MemoryStorePort` (SQLite) and `VectorStorePort` (Qdrant/Hybrid)."""

    def __init__(
        self,
        sqlite_store: MemoryStorePort,
        vector_store: VectorStorePort,
    ) -> None:
        self.sqlite_store = sqlite_store
        self.vector_store = vector_store

    # ------------------------------------------------------------------
    # Working Memory
    # ------------------------------------------------------------------

    def upsert_thread(
        self,
        thread_id: str,
        *,
        title: str | None = None,
        project_id: str | None = None,
        scene_id: str | None = None,
        is_pinned: bool | None = None,
    ) -> dict[str, Any]:
        if hasattr(self.sqlite_store, "upsert_thread"):
            return self.sqlite_store.upsert_thread(
                thread_id,
                title=title,
                project_id=project_id,
                scene_id=scene_id,
                is_pinned=is_pinned,
            )
        return {
            "thread_id": thread_id,
            "title": title or "New Conversation",
            "project_id": project_id,
            "scene_id": scene_id,
            "is_pinned": bool(is_pinned) if is_pinned is not None else False,
            "message_count": 0,
            "latest_preview_id": None,
        }

    def get_thread(self, thread_id: str) -> dict[str, Any] | None:
        if hasattr(self.sqlite_store, "get_thread"):
            return self.sqlite_store.get_thread(thread_id)
        return None

    def update_thread(
        self,
        thread_id: str,
        *,
        title: str | None = None,
        is_pinned: bool | None = None,
    ) -> dict[str, Any] | None:
        return self.sqlite_store.update_thread(
            thread_id,
            title=title,
            is_pinned=is_pinned,
        )

    def delete_thread(self, thread_id: str) -> bool:
        return self.sqlite_store.delete_thread(thread_id)

    def record_message(self, thread_id: str, message: ChatMessage) -> None:
        self.sqlite_store.save_message(thread_id, message)

    def get_working_context(self, thread_id: str, limit: int = 30) -> list[ChatMessage]:
        return self.sqlite_store.get_thread_messages(thread_id, limit=limit)

    def list_threads(
        self,
        limit: int = 50,
        project_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.sqlite_store.list_threads(limit=limit, project_id=project_id)

    # ------------------------------------------------------------------
    # Episodic Memory (Dual-Write: SQLite + Vector Index)
    # ------------------------------------------------------------------

    def remember(
        self,
        key: str,
        content: str,
        *,
        project_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        """Persist an episodic preference/lesson to SQLite and index it semantically."""
        norm_project = project_id.strip() if isinstance(project_id, str) and project_id.strip() else None
        self.sqlite_store.save_episodic_note(
            project_id=norm_project,
            key=key,
            content=content,
            metadata=metadata,
        )
        doc_id = f"{norm_project or 'global'}:{key}"
        vec_meta = dict(metadata or {})
        vec_meta.update({"project_id": norm_project, "key": key})
        self.vector_store.upsert(
            collection=EPISODIC_VECTOR_COLLECTION,
            doc_id=doc_id,
            text=f"{key}: {content}",
            metadata=vec_meta,
        )

    def recall_episodic(
        self,
        query: str,
        *,
        project_id: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        """Merge SQLite FTS/LIKE episodic recall with semantic vector recall."""
        norm_project = project_id.strip() if isinstance(project_id, str) and project_id.strip() else None
        sql_hits = self.sqlite_store.recall_episodic(query, project_id=norm_project, limit=limit)
        vec_hits = self.vector_store.search(EPISODIC_VECTOR_COLLECTION, query, limit=limit)

        merged: list[dict[str, Any]] = []
        seen_keys: set[str] = set()

        for item in sql_hits:
            dedupe_key = f"{item.get('project_id') or 'global'}:{item.get('key')}"
            if dedupe_key not in seen_keys:
                seen_keys.add(dedupe_key)
                merged.append({**item, "source": "sqlite"})

        for hit in vec_hits:
            meta = hit.get("metadata") or {}
            hit_project = meta.get("project_id")
            if norm_project is not None and hit_project not in (None, norm_project):
                continue
            hit_key = meta.get("key") or hit.get("doc_id")
            dedupe_key = f"{hit_project or 'global'}:{hit_key}"
            if dedupe_key not in seen_keys:
                seen_keys.add(dedupe_key)
                merged.append(
                    {
                        "project_id": hit_project,
                        "key": hit_key,
                        "content": hit.get("text", ""),
                        "metadata": meta,
                        "score": hit.get("score", 0.0),
                        "source": "vector",
                    }
                )
        return merged[:limit]

    # ------------------------------------------------------------------
    # Semantic Vector Memory
    # ------------------------------------------------------------------

    def index_document(
        self,
        doc_id: str,
        text: str,
        *,
        collection: str = DEFAULT_SEMANTIC_COLLECTION,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        self.vector_store.upsert(
            collection=collection,
            doc_id=doc_id,
            text=text,
            metadata=metadata,
        )

    def semantic_search(
        self,
        query: str,
        *,
        collection: str = DEFAULT_SEMANTIC_COLLECTION,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        return self.vector_store.search(collection=collection, query=query, limit=limit)

    # ------------------------------------------------------------------
    # Artifact / Preview & Trace Memory
    # ------------------------------------------------------------------

    def _sync_preview_vector(self, preview: PreviewBundle) -> None:
        self.vector_store.upsert(
            collection="previews",
            doc_id=preview.preview_id,
            text=f"{preview.title}. {preview.summary}",
            metadata={
                "preview_id": preview.preview_id,
                "thread_id": preview.thread_id,
                "project_id": preview.project_id,
                "kind": preview.kind,
                "status": preview.status,
            },
        )

    def stage_preview(self, preview: PreviewBundle) -> PreviewBundle:
        self.sqlite_store.save_preview(preview)
        self._sync_preview_vector(preview)
        return preview

    def get_preview(self, preview_id: str) -> PreviewBundle | None:
        return self.sqlite_store.get_preview(preview_id)

    def list_previews(self, thread_id: str | None = None, limit: int = 50) -> list[PreviewBundle]:
        return self.sqlite_store.list_previews(thread_id=thread_id, limit=limit)

    def update_preview_status(self, preview_id: str, status: PreviewStatus) -> PreviewBundle | None:
        if hasattr(self.sqlite_store, "update_preview_status"):
            updated = self.sqlite_store.update_preview_status(preview_id, status)
        else:
            existing = self.sqlite_store.get_preview(preview_id)
            if existing is None:
                return None
            updated = existing.model_copy(update={"status": status})
            self.sqlite_store.save_preview(updated)
        if updated is not None:
            self._sync_preview_vector(updated)
        return updated

    def save_trace(self, task_id: str, thread_id: str, trace: dict[str, Any]) -> None:
        self.sqlite_store.save_trace(task_id, thread_id, trace)

    def get_trace(self, task_id: str) -> dict[str, Any] | None:
        return self.sqlite_store.get_trace(task_id)

    # ------------------------------------------------------------------
    # Unified Context Hydration for Agents
    # ------------------------------------------------------------------

    def build_context_bundle(
        self,
        thread_id: str,
        query: str,
        *,
        project_id: str | None = None,
        semantic_collection: str = DEFAULT_SEMANTIC_COLLECTION,
        message_limit: int = 20,
        episodic_limit: int = 5,
        semantic_limit: int = 5,
    ) -> dict[str, Any]:
        """Hydrate working, episodic, semantic, and recent preview context in one call."""
        return {
            "thread_id": thread_id,
            "project_id": project_id,
            "messages": self.get_working_context(thread_id, limit=message_limit),
            "episodic": self.recall_episodic(query, project_id=project_id, limit=episodic_limit),
            "semantic": self.semantic_search(query, collection=semantic_collection, limit=semantic_limit),
            "recent_previews": self.list_previews(thread_id=thread_id, limit=5),
        }

    def close(self) -> None:
        if hasattr(self.sqlite_store, "close"):
            self.sqlite_store.close()
        if hasattr(self.vector_store, "close"):
            self.vector_store.close()
