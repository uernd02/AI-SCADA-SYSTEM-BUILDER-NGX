"""Hybrid Vector Store — Local Embedded Qdrant today, Remote Cloud Qdrant tomorrow.

Implements `VectorStorePort` with:
- Embedded local Qdrant (`QdrantClient(path=storage_path)`) by default
- Seamless remote Qdrant Cloud / Server (`QdrantClient(url=qdrant_url)`) when configured
- Deterministic offline hashed dense embeddings using pure NumPy (zero internet or model downloads)
- Optional pluggable `embedder` callback for upgrading to neural embeddings anytime
- Safe lock-conflict handling: falls back to an in-memory cosine + lexical hybrid index ONLY on
  unrecoverable local storage lock errors (calling `close()` before replacing the client), while
  keeping remote Qdrant clients retryable and never silently dropping indexed vectors on transient errors.
"""

from __future__ import annotations

import hashlib
import logging
import math
import re
import threading
import uuid
from pathlib import Path
from typing import Any, Callable

import numpy as np

from ..domain.policies import redact_secrets

logger = logging.getLogger(__name__)

EmbedderFn = Callable[[str], list[float]]

_TOKEN_RE = re.compile(r"[a-z0-9_]+")
_NAMESPACE = uuid.UUID("7f3b5c92-8e4a-4b9f-a8c1-2c9d8f6e1010")


def _redact_recursive(value: Any) -> Any:
    """Recursively redact secrets from nested keys and values."""
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [_redact_recursive(item) for item in value]
    if isinstance(value, tuple):
        return [_redact_recursive(item) for item in value]
    if isinstance(value, dict):
        return {redact_secrets(str(k)): _redact_recursive(v) for k, v in value.items()}
    return value


def _is_local_lock_error(exc: BaseException) -> bool:
    """Return True if an exception indicates an unrecoverable local file lock conflict."""
    if isinstance(exc, (BlockingIOError, PermissionError)):
        return True
    msg = str(exc).lower()
    lock_markers = (
        "already accessed by another instance",
        "portalocker",
        "lock",
        "resource temporarily unavailable",
        "database is locked",
    )
    return any(marker in msg for marker in lock_markers)


def _tokenize(text: str) -> list[str]:
    return _TOKEN_RE.findall((text or "").lower())


def hashed_embed(text: str, dim: int = 256) -> list[float]:
    """Deterministic offline dense embedding via signed feature hashing (unigrams + char 3-grams).

    Requires only NumPy and Python stdlib `hashlib`, making semantic/fuzzy vector search
    work 100% offline in air-gapped industrial SCADA environments.
    """
    vec = np.zeros(dim, dtype=np.float32)
    tokens = _tokenize(text)
    if not tokens:
        return vec.tolist()

    feature_counts: dict[str, float] = {}
    for tok in tokens:
        feature_counts[f"w:{tok}"] = feature_counts.get(f"w:{tok}", 0.0) + 1.0
        if len(tok) >= 3:
            padded = f"<{tok}>"
            for i in range(len(padded) - 2):
                gram = f"c:{padded[i : i + 3]}"
                feature_counts[gram] = feature_counts.get(gram, 0.0) + 0.35

    for idx in range(len(tokens) - 1):
        bigram = f"b:{tokens[idx]}_{tokens[idx + 1]}"
        feature_counts[bigram] = feature_counts.get(bigram, 0.0) + 0.6

    for feat, count in feature_counts.items():
        digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
        bucket = int.from_bytes(digest[:4], "little") % dim
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        weight = 1.0 + math.log(count) if count > 1.0 else count
        vec[bucket] += sign * weight

    norm = float(np.linalg.norm(vec))
    if norm > 0.0:
        vec /= norm
    return vec.tolist()


def _lexical_overlap_score(query_tokens: set[str], text: str) -> float:
    if not query_tokens:
        return 0.0
    doc_tokens = set(_tokenize(text))
    if not doc_tokens:
        return 0.0
    overlap = len(query_tokens & doc_tokens)
    return overlap / float(len(query_tokens))


def _point_uuid(collection: str, doc_id: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"{collection}:{doc_id}"))


class HybridVectorStore:
    """Qdrant-backed hybrid vector store with deterministic offline embeddings and safe fallback."""

    def __init__(
        self,
        storage_path: str | Path,
        qdrant_url: str | None = None,
        *,
        qdrant_api_key: str | None = None,
        vector_size: int = 256,
        embedder: EmbedderFn | None = None,
    ) -> None:
        self._storage_path = str(storage_path)
        self._qdrant_url = qdrant_url
        self._vector_size = int(vector_size)
        self._embedder: EmbedderFn = embedder or (lambda txt: hashed_embed(txt, dim=self._vector_size))
        self._lock = threading.RLock()
        self._client: Any = None
        self._qdrant_models: Any = None
        self._backend_mode: str = "memory_fallback"
        self._fallback_collections: dict[str, dict[str, dict[str, Any]]] = {}
        self._ensured_collections: set[str] = set()

        self._init_backend(qdrant_api_key=qdrant_api_key)

    @property
    def backend_mode(self) -> str:
        """One of: 'qdrant_local', 'qdrant_remote', or 'memory_fallback'."""
        return self._backend_mode

    @property
    def vector_size(self) -> int:
        return self._vector_size

    def _close_client_safely(self) -> None:
        if self._client is not None:
            try:
                self._client.close()
            except Exception:
                pass
            self._client = None
        self._ensured_collections.clear()

    def _init_backend(self, *, qdrant_api_key: str | None = None) -> None:
        try:
            from qdrant_client import QdrantClient
            from qdrant_client.http import models as qmodels
        except Exception as exc:
            logger.warning(
                "qdrant-client unavailable (%s); using in-memory vector fallback.",
                redact_secrets(str(exc)),
            )
            self._backend_mode = "memory_fallback"
            return

        self._qdrant_models = qmodels
        if self._qdrant_url:
            self._client = QdrantClient(
                url=self._qdrant_url,
                api_key=qdrant_api_key,
                timeout=10.0,
            )
            self._backend_mode = "qdrant_remote"
            return

        try:
            if self._storage_path == ":memory:":
                self._client = QdrantClient(location=":memory:")
            else:
                path_obj = Path(self._storage_path)
                path_obj.mkdir(parents=True, exist_ok=True)
                self._client = QdrantClient(path=str(path_obj.resolve()))
            self._backend_mode = "qdrant_local"
        except Exception as exc:
            self._close_client_safely()
            logger.warning(
                "Local Qdrant initialization fell back to memory index: %s",
                redact_secrets(str(exc)),
            )
            self._backend_mode = "memory_fallback"

    def _handle_qdrant_runtime_error(self, operation: str, exc: Exception) -> bool:
        """Handle Qdrant runtime errors without silently discarding data on transient faults.

        Returns True if the store cleanly transitioned to `memory_fallback` (local lock error),
        otherwise logs a redacted warning and re-raises so callers can retry with `self._client` intact.
        """
        redacted_err = redact_secrets(str(exc))
        if self._backend_mode == "qdrant_local" and _is_local_lock_error(exc):
            logger.warning(
                "Local Qdrant lock conflict during %s; closing local client and switching to memory fallback: %s",
                operation,
                redacted_err,
            )
            self._close_client_safely()
            self._backend_mode = "memory_fallback"
            return True

        logger.warning(
            "Qdrant %s error (%s) — keeping client intact for retry: %s",
            operation,
            self._backend_mode,
            redacted_err,
        )
        raise RuntimeError(f"Vector store '{operation}' failed: {redacted_err}") from None

    def _embed(self, text: str) -> list[float]:
        vec = self._embedder(text)
        arr = np.asarray(vec, dtype=np.float32)
        if arr.ndim != 1:
            arr = arr.reshape(-1)
        if arr.size != self._vector_size:
            if arr.size < self._vector_size:
                arr = np.pad(arr, (0, self._vector_size - arr.size))
            else:
                arr = arr[: self._vector_size]
        norm = float(np.linalg.norm(arr))
        if norm > 0.0:
            arr = arr / norm
        return arr.tolist()

    def _ensure_qdrant_collection(self, collection: str) -> None:
        if collection in self._ensured_collections or self._client is None:
            return
        if not self._client.collection_exists(collection):
            self._client.create_collection(
                collection_name=collection,
                vectors_config=self._qdrant_models.VectorParams(
                    size=self._vector_size,
                    distance=self._qdrant_models.Distance.COSINE,
                ),
            )
        self._ensured_collections.add(collection)

    def upsert(
        self,
        collection: str,
        doc_id: str,
        text: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        safe_doc_id = redact_secrets(str(doc_id))
        safe_text = redact_secrets(text)
        safe_meta = _redact_recursive(metadata or {})
        vector = self._embed(safe_text)

        with self._lock:
            if self._client is not None:
                try:
                    self._ensure_qdrant_collection(collection)
                    point = self._qdrant_models.PointStruct(
                        id=_point_uuid(collection, safe_doc_id),
                        vector=vector,
                        payload={
                            "doc_id": safe_doc_id,
                            "text": safe_text,
                            "metadata": safe_meta,
                            "collection": collection,
                        },
                    )
                    self._client.upsert(collection_name=collection, points=[point], wait=True)
                    return
                except Exception as exc:
                    self._handle_qdrant_runtime_error("upsert", exc)

            bucket = self._fallback_collections.setdefault(collection, {})
            bucket[safe_doc_id] = {
                "doc_id": safe_doc_id,
                "text": safe_text,
                "metadata": safe_meta,
                "vector": np.asarray(vector, dtype=np.float32),
            }

    def search(
        self,
        collection: str,
        query: str,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        effective_limit = max(1, int(limit))
        query_vec = self._embed(query)
        query_tokens = set(_tokenize(query))

        with self._lock:
            if self._client is not None:
                try:
                    if not self._client.collection_exists(collection):
                        return []
                    fetch_limit = max(effective_limit * 3, 12)
                    if hasattr(self._client, "query_points"):
                        resp = self._client.query_points(
                            collection_name=collection,
                            query=query_vec,
                            limit=fetch_limit,
                            with_payload=True,
                        )
                        hits = list(getattr(resp, "points", resp))
                    else:
                        hits = list(
                            self._client.search(
                                collection_name=collection,
                                query_vector=query_vec,
                                limit=fetch_limit,
                                with_payload=True,
                            )
                        )
                    ranked: list[dict[str, Any]] = []
                    for hit in hits:
                        payload = getattr(hit, "payload", None) or {}
                        text = str(payload.get("text", ""))
                        vec_score = float(getattr(hit, "score", 0.0) or 0.0)
                        lex_score = _lexical_overlap_score(query_tokens, text)
                        hybrid_score = round((0.75 * vec_score) + (0.25 * lex_score), 6)
                        ranked.append(
                            {
                                "doc_id": str(payload.get("doc_id", getattr(hit, "id", ""))),
                                "text": text,
                                "metadata": payload.get("metadata") or {},
                                "score": hybrid_score,
                                "vector_score": round(vec_score, 6),
                                "lexical_score": round(lex_score, 6),
                                "collection": collection,
                            }
                        )
                    ranked.sort(key=lambda item: item["score"], reverse=True)
                    return ranked[:effective_limit]
                except Exception as exc:
                    self._handle_qdrant_runtime_error("search", exc)

            bucket = self._fallback_collections.get(collection)
            if not bucket:
                return []

            q_arr = np.asarray(query_vec, dtype=np.float32)
            scored: list[dict[str, Any]] = []
            for entry in bucket.values():
                vec_score = float(np.dot(q_arr, entry["vector"]))
                lex_score = _lexical_overlap_score(query_tokens, entry["text"])
                hybrid_score = round((0.75 * vec_score) + (0.25 * lex_score), 6)
                scored.append(
                    {
                        "doc_id": entry["doc_id"],
                        "text": entry["text"],
                        "metadata": entry["metadata"],
                        "score": hybrid_score,
                        "vector_score": round(vec_score, 6),
                        "lexical_score": round(lex_score, 6),
                        "collection": collection,
                    }
                )
            scored.sort(key=lambda item: item["score"], reverse=True)
            return scored[:effective_limit]

    def delete(self, collection: str, doc_id: str) -> bool:
        safe_doc_id = redact_secrets(str(doc_id))
        with self._lock:
            if self._client is not None:
                try:
                    if not self._client.collection_exists(collection):
                        return False
                    self._client.delete(
                        collection_name=collection,
                        points_selector=self._qdrant_models.PointIdsList(
                            points=[_point_uuid(collection, safe_doc_id)]
                        ),
                        wait=True,
                    )
                    return True
                except Exception as exc:
                    self._handle_qdrant_runtime_error("delete", exc)

            bucket = self._fallback_collections.get(collection)
            if bucket and safe_doc_id in bucket:
                del bucket[safe_doc_id]
                return True
            return False

    def list_collections(self) -> list[str]:
        with self._lock:
            if self._client is not None:
                try:
                    resp = self._client.get_collections()
                    return [c.name for c in getattr(resp, "collections", [])]
                except Exception as exc:
                    self._handle_qdrant_runtime_error("list_collections", exc)
            return sorted(self._fallback_collections.keys())

    def close(self) -> None:
        with self._lock:
            self._close_client_safely()
