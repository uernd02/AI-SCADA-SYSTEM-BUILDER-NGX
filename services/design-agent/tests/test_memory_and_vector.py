"""Unit & integration tests for SqliteMemoryStore, HybridVectorStore, and MemoryManager.

Includes regression tests for HIGH-6 (VectorStore transient vs lock error handling),
MED-1 (recursive key/value/doc_id redaction), and MED-8 (transactional rollback, empty
project_id normalization, cascade delete of previews/traces, LIKE escaping, vector status sync).
"""

from __future__ import annotations

from pathlib import Path
import sqlite3
from types import SimpleNamespace

import pytest

from design_agent.domain.contracts import (
    ChatMessage,
    PreviewBundle,
    SceneBlueprint,
    SceneNodeSpec,
    generate_auto_thread_title,
)
from design_agent.memory import HybridVectorStore, MemoryManager, SqliteMemoryStore, hashed_embed
from design_agent.ports.memory_port import MemoryStorePort, VectorStorePort


def test_sqlite_store_satisfies_protocol_and_persists_all_tables(tmp_path: Path) -> None:
    db_file = tmp_path / "design_memory.sqlite3"
    store = SqliteMemoryStore(db_file)
    try:
        assert isinstance(store, MemoryStorePort)

        # Thread + messages with secret redaction (both values & keys)
        thread = store.upsert_thread("thr_001", project_id="proj_water", scene_id="scn_main")
        assert thread["thread_id"] == "thr_001"
        assert thread["project_id"] == "proj_water"

        store.save_message(
            "thr_001",
            ChatMessage(role="user", content="Design booster pump station with key sk-secret1234567890"),
        )
        store.save_message(
            "thr_001",
            ChatMessage(role="assistant", content="Staged ISA-101 layout for booster pump station."),
        )

        msgs = store.get_thread_messages("thr_001", limit=10)
        assert len(msgs) == 2
        assert "[redacted]" in msgs[0].content
        assert "sk-secret1234567890" not in msgs[0].content

        threads = store.list_threads(limit=10)
        assert len(threads) == 1
        assert threads[0]["message_count"] == 2
        assert "sk-secret1234567890" not in threads[0]["title"]

        # Episodic notes + FTS5/LIKE recall + recursive key/value redaction (MED-1)
        store.save_episodic_note(
            "proj_water",
            "isa_profile",
            "Always use ISA-101 high performance gray palette for VFD G120C faceplates.",
            {"source": "engineer_pref", "sk-keyname123456": "Bearer supersecrettoken12345"},
        )
        store.save_episodic_note(
            "proj_water",
            "vfd_limits",
            "Default VFD frequency setpoint bounds are 0 to 50 Hz.",
        )

        recalled = store.recall_episodic("G120C faceplate", project_id="proj_water", limit=5)
        assert len(recalled) >= 1
        assert recalled[0]["key"] == "isa_profile"
        meta_str = str(recalled[0]["metadata"])
        assert "supersecrettoken12345" not in meta_str
        assert "sk-keyname123456" not in meta_str

        # PreviewBundle persistence & status update
        preview = PreviewBundle(
            preview_id="prv_test001",
            thread_id="thr_001",
            task_id="tsk_001",
            project_id="proj_water",
            scene_id="scn_main",
            title="Booster Pump Station Preview",
            summary="2 pumps + Siemens G120C VFD faceplate",
            blueprint=SceneBlueprint(
                name="Booster Pump Station",
                nodes=[SceneNodeSpec(nodeId="n1", componentId="pump-centrifugal", label="PMP-101")],
            ),
        )
        store.save_preview(preview)
        loaded = store.get_preview("prv_test001")
        assert loaded is not None
        assert loaded.status == "staged"
        assert len(loaded.blueprint.nodes) == 1

        updated = store.update_preview_status("prv_test001", "applied")
        assert updated is not None
        assert updated.status == "applied"
        assert store.get_preview("prv_test001").status == "applied"
        assert len(store.list_previews(thread_id="thr_001")) == 1

        # Traces with secret redaction
        store.save_trace(
            "tsk_001",
            "thr_001",
            {"steps": ["route", "draft", "review"], "header": "x-goog-api-key: AIzaSySecretKey123456789"},
        )
        trace = store.get_trace("tsk_001")
        assert trace is not None
        assert trace["steps"] == ["route", "draft", "review"]
        assert "AIzaSySecretKey123456789" not in str(trace)
    finally:
        store.close()


def test_med8_sqlite_normalization_cascade_delete_and_like_escape(tmp_path: Path) -> None:
    """MED-8: empty project_id -> None, cascade delete previews/traces, LIKE wildcard escaping."""
    store = SqliteMemoryStore(tmp_path / "med8.sqlite3")
    try:
        # Empty project_id normalized to None
        t = store.upsert_thread("thr_del", project_id="", scene_id="   ")
        assert t["project_id"] is None
        assert t["scene_id"] is None

        store.save_episodic_note("", "percent_rule", "Use 100% flow scaling with tag_a_b.")
        store.save_episodic_note("", "other_note", "Unrelated boiler note.")
        notes = store.recall_episodic("", project_id="", limit=10)
        assert all(n["project_id"] is None for n in notes)

        # LIKE escaping: searching for literal "%" should NOT match unrelated notes
        store._fts_enabled = False  # force LIKE fallback path
        pct_hits = store.recall_episodic("%", limit=10)
        assert len(pct_hits) == 1
        assert pct_hits[0]["key"] == "percent_rule"

        # Cascade delete previews and traces when thread is deleted
        store.save_message("thr_del", ChatMessage(role="user", content="hello"))
        store.save_preview(
            PreviewBundle(
                preview_id="prv_del",
                thread_id="thr_del",
                task_id="tsk_del",
                project_id="",
                title="To be deleted",
                summary="Cascade test",
            )
        )
        store.save_trace("tsk_del", "thr_del", {"ok": True})
        assert store.get_preview("prv_del").project_id is None
        assert store.get_trace("tsk_del") is not None

        assert store.delete_thread("thr_del") is True
        assert store.get_thread("thr_del") is None
        assert store.get_thread_messages("thr_del") == []
        assert store.get_preview("prv_del") is None
        assert store.get_trace("tsk_del") is None
    finally:
        store.close()


def test_hashed_embed_deterministic_and_offline() -> None:
    v1 = hashed_embed("Siemens G120C VFD frequency setpoint 50 Hz", dim=128)
    v2 = hashed_embed("Siemens G120C VFD frequency setpoint 50 Hz", dim=128)
    v3 = hashed_embed("Tank level transmitter ultrasonic sensor", dim=128)
    assert len(v1) == 128
    assert v1 == v2
    assert v1 != v3


def test_hybrid_vector_store_qdrant_local_lock_fallback_and_doc_id_redaction(tmp_path: Path) -> None:
    qdrant_dir = tmp_path / "qdrant_local"
    store1 = HybridVectorStore(qdrant_dir)
    store2 = None
    try:
        assert isinstance(store1, VectorStorePort)
        assert store1.backend_mode == "qdrant_local"

        # MED-1: doc_id, text, metadata keys & values are all redacted
        store1.upsert(
            "devices",
            "g120c:sk-secretid12345678",
            "Siemens SINAMICS G120C Variable Frequency Drive Modbus holding register 40001 frequency setpoint",
            {"vendor": "Siemens", "sk-metakey123456": "sk-neverstorethis99999"},
        )
        store1.upsert(
            "devices",
            "tank_01",
            "Stainless steel water storage tank with high level switch",
            {"vendor": "Generic"},
        )

        hits = store1.search("devices", "Siemens G120C frequency setpoint", limit=2)
        assert len(hits) == 2
        assert "sk-secretid12345678" not in hits[0]["doc_id"]
        assert "[redacted]" in hits[0]["doc_id"]
        meta_str = str(hits[0]["metadata"])
        assert "sk-neverstorethis99999" not in meta_str
        assert "sk-metakey123456" not in meta_str

        # Opening a second store on the same local Qdrant path triggers graceful lock fallback
        store2 = HybridVectorStore(qdrant_dir)
        assert store2.backend_mode == "memory_fallback"
        store2.upsert("devices", "pump_01", "Centrifugal booster pump flow control")
        fb_hits = store2.search("devices", "centrifugal pump", limit=3)
        assert len(fb_hits) == 1
        assert fb_hits[0]["doc_id"] == "pump_01"
    finally:
        store1.close()
        if store2 is not None:
            store2.close()


def test_high6_vector_store_preserves_client_on_transient_errors_and_closes_on_local_lock(
    tmp_path: Path,
) -> None:
    """HIGH-6: transient runtime errors must NOT destroy self._client or drop vectors; local lock closes client cleanly."""
    store = HybridVectorStore(":memory:")
    try:
        assert store.backend_mode == "qdrant_local"
        store.upsert("docs", "d1", "Boiler pressure control PID loop")

        # 1. Transient error on remote mode keeps client intact and retryable
        calls = {"n": 0}
        closed = {"called": False}

        class FakeRemoteClient:
            def collection_exists(self, name: str) -> bool:
                return True

            def query_points(self, **kwargs):
                calls["n"] += 1
                if calls["n"] == 1:
                    raise TimeoutError("transient timeout with Bearer tok_secret_987654321")
                return SimpleNamespace(
                    points=[
                        SimpleNamespace(
                            id="1",
                            score=0.95,
                            payload={"doc_id": "d1", "text": "Boiler pressure control", "metadata": {}},
                        )
                    ]
                )

            def close(self) -> None:
                closed["called"] = True

        store._close_client_safely()
        store._client = FakeRemoteClient()
        store._backend_mode = "qdrant_remote"

        with pytest.raises(RuntimeError) as exc_info:
            store.search("docs", "boiler pressure")
        assert "tok_secret_987654321" not in str(exc_info.value)
        assert store._client is not None
        assert store.backend_mode == "qdrant_remote"
        assert closed["called"] is False

        # Retry succeeds with same intact remote client!
        retry_hits = store.search("docs", "boiler pressure")
        assert len(retry_hits) == 1
        assert retry_hits[0]["doc_id"] == "d1"

        # 2. Local lock error calls close() before transitioning to memory_fallback
        lock_closed = {"called": False}

        class FakeLockedLocalClient:
            def collection_exists(self, name: str) -> bool:
                raise BlockingIOError("Storage folder already accessed by another instance")

            def close(self) -> None:
                lock_closed["called"] = True

        store._client = FakeLockedLocalClient()
        store._backend_mode = "qdrant_local"
        store.upsert("docs", "d2", "Cooling tower fan VFD")
        assert lock_closed["called"] is True
        assert store._client is None
        assert store.backend_mode == "memory_fallback"
        assert len(store.search("docs", "cooling tower fan")) == 1
    finally:
        store.close()


def test_memory_manager_unified_facade_and_preview_status_vector_sync(tmp_path: Path) -> None:
    """MED-8: MemoryManager.update_preview_status syncs updated status into vector store metadata."""
    sqlite_store = SqliteMemoryStore(tmp_path / "mgr.sqlite3")
    vector_store = HybridVectorStore(tmp_path / "mgr_qdrant")
    mgr = MemoryManager(sqlite_store, vector_store)
    try:
        mgr.upsert_thread("thr_mgr", title="RO Plant Twin", project_id="proj_ro")
        mgr.record_message("thr_mgr", ChatMessage(role="user", content="Add high-pressure RO pump faceplate"))
        mgr.remember(
            "ro_membrane_rule",
            "High-pressure RO feed pumps require dry-run interlock and confirm=True on STOP.",
            project_id="proj_ro",
        )
        mgr.index_document(
            "doc_ro_pump",
            "Reverse Osmosis high pressure pump with VFD speed control and pressure transmitter",
            metadata={"category": "water_treatment"},
        )

        preview = PreviewBundle(
            preview_id="prv_ro_1",
            thread_id="thr_mgr",
            task_id="tsk_ro_1",
            project_id="proj_ro",
            title="RO Feed Pump Faceplate",
            summary="High-pressure RO pump VFD controls",
        )
        mgr.stage_preview(preview)
        mgr.update_preview_status("prv_ro_1", "saved_library")

        vec_previews = mgr.semantic_search("RO Feed Pump Faceplate", collection="previews", limit=3)
        assert len(vec_previews) >= 1
        assert vec_previews[0]["metadata"]["status"] == "saved_library"

        bundle = mgr.build_context_bundle(
            "thr_mgr",
            "RO high pressure pump interlock",
            project_id="proj_ro",
        )
        assert len(bundle["messages"]) == 1
        assert len(bundle["episodic"]) >= 1
        assert len(bundle["semantic"]) >= 1
        assert bundle["semantic"][0]["doc_id"] == "doc_ro_pump"
    finally:
        mgr.close()


def test_generate_auto_thread_title_clean_concise_and_redacted() -> None:
    assert (
        generate_auto_thread_title("Please can you design a Siemens V20 VFD faceplate")
        == "Siemens V20 VFD Faceplate"
    )
    assert (
        generate_auto_thread_title("Build a 6-DOF robotic palletizing cell")
        == "6-DOF Robotic Palletizing Cell"
    )
    assert (
        generate_auto_thread_title("amader jonno ekta water pump template banao")
        == "Water Pump Template"
    )

    # Secret redaction must never leak raw API keys or tokens, and `[redacted].` stays lowercase
    redacted_title = generate_auto_thread_title(
        "Design booster pump station using key sk-supersecretkey987654321."
    )
    assert "sk-supersecretkey987654321" not in redacted_title
    assert "[redacted]" in redacted_title
    assert "[Redacted]" not in redacted_title

    punct_redacted = generate_auto_thread_title("Build tank with [redacted]. and ([redacted]), ok")
    assert "[redacted]" in punct_redacted
    assert "[Redacted]" not in punct_redacted

    # Clean truncation capped at max_len
    long_prompt = (
        "Please create a complete SCADA water treatment plant with feed tank, "
        "Siemens SINAMICS V20 VFD, booster pump, discharge valve, and flow meter"
    )
    capped = generate_auto_thread_title(long_prompt, max_len=40)
    assert len(capped) <= 40
    assert capped.endswith("…")

    # Route fallback & blank prompt fallback
    assert generate_auto_thread_title("   ", route_id="vfd_device_faceplate") == "VFD Device Faceplate"
    assert generate_auto_thread_title("please") == "New Conversation"


def test_sqlite_thread_pin_rename_project_scope_latest_preview_and_preserve(tmp_path: Path) -> None:
    store = SqliteMemoryStore(tmp_path / "threads_mgmt.sqlite3")
    try:
        t1 = store.upsert_thread("thr_1", title="New Conversation", project_id="proj_a")
        t2 = store.upsert_thread("thr_2", title="New Chat", project_id="proj_a")
        t3 = store.upsert_thread("thr_3", title="Cooling Tower", project_id="proj_b")

        assert t1["is_pinned"] is False
        assert t1["latest_preview_id"] is None

        # First user message auto-titles placeholder threads
        store.save_message("thr_1", ChatMessage(role="user", content="Please design a Siemens V20 VFD faceplate"))
        store.save_message("thr_2", ChatMessage(role="user", content="Build a 6-DOF robotic palletizing cell"))

        assert store.get_thread("thr_1")["title"] == "Siemens V20 VFD Faceplate"
        assert store.get_thread("thr_2")["title"] == "6-DOF Robotic Palletizing Cell"

        # Stage previews -> latest_preview_id reflects most recently updated preview
        store.save_preview(
            PreviewBundle(
                preview_id="prv_t1_old",
                thread_id="thr_1",
                task_id="tsk_1",
                project_id="proj_a",
                title="Old Preview",
                summary="First",
            )
        )
        store.save_preview(
            PreviewBundle(
                preview_id="prv_t1_new",
                thread_id="thr_1",
                task_id="tsk_2",
                project_id="proj_a",
                title="New Preview",
                summary="Second",
            )
        )
        assert store.get_thread("thr_1")["latest_preview_id"] == "prv_t1_new"

        # Manual rename + pin on older thread thr_1
        renamed = store.update_thread(
            "thr_1",
            title="Main VFD Station sk-secret999999999",
            is_pinned=True,
        )
        assert renamed is not None
        assert renamed["is_pinned"] is True
        assert "sk-secret999999999" not in renamed["title"]
        assert "[redacted]" in renamed["title"]
        custom_title = renamed["title"]

        # Subsequent upsert_thread & user messages MUST preserve custom title and is_pinned!
        store.upsert_thread("thr_1", project_id="proj_a")
        store.save_message("thr_1", ChatMessage(role="user", content="Now add pressure transmitter"))
        still_thr1 = store.get_thread("thr_1")
        assert still_thr1["title"] == custom_title
        assert still_thr1["is_pinned"] is True
        assert still_thr1["message_count"] == 2

        # Pinning puts thr_1 ahead of newer thr_2 and thr_3
        all_threads = store.list_threads(limit=50)
        assert all_threads[0]["thread_id"] == "thr_1"
        assert all_threads[0]["is_pinned"] is True
        assert all_threads[0]["latest_preview_id"] == "prv_t1_new"

        # Project-scoped listing returns only proj_a threads (pinned first)
        proj_a_threads = store.list_threads(limit=50, project_id="proj_a")
        assert [t["thread_id"] for t in proj_a_threads] == ["thr_1", "thr_2"]
        proj_b_threads = store.list_threads(limit=50, project_id="proj_b")
        assert [t["thread_id"] for t in proj_b_threads] == ["thr_3"]

        # Unpinning thr_1 and touching thr_2 puts thr_2 ahead of thr_1
        unpinned = store.update_thread("thr_1", is_pinned=False)
        assert unpinned is not None
        assert unpinned["is_pinned"] is False
        store.save_message("thr_2", ChatMessage(role="user", content="Add safety fence"))
        proj_a_after_unpin = store.list_threads(limit=50, project_id="proj_a")
        assert [t["thread_id"] for t in proj_a_after_unpin] == ["thr_2", "thr_1"]

        # Validation errors & missing thread
        with pytest.raises(ValueError):
            store.update_thread("thr_1", title="   ")
        with pytest.raises(ValueError):
            store.update_thread("thr_1", title="A" * 121)
        assert store.update_thread("thr_nonexistent", title="Valid") is None
        assert store.delete_thread("thr_nonexistent") is False
    finally:
        store.close()


def test_sqlite_idempotent_migration_adds_is_pinned_to_legacy_db(tmp_path: Path) -> None:
    """Legacy memory.sqlite without `is_pinned` column upgrades seamlessly with zero data loss."""
    legacy_db = tmp_path / "legacy_memory.sqlite"
    conn = sqlite3.connect(str(legacy_db))
    try:
        conn.executescript(
            """
            CREATE TABLE threads (
                thread_id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT 'New Design Thread',
                project_id TEXT,
                scene_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                thread_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                name TEXT,
                tool_call_id TEXT,
                tool_calls_json TEXT NOT NULL DEFAULT '[]',
                timestamp TEXT NOT NULL
            );
            INSERT INTO threads (thread_id, title, project_id, scene_id, created_at, updated_at)
            VALUES ('thr_legacy_1', 'Legacy Boiler Screen', 'proj_legacy', 'scn_1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
            INSERT INTO messages (thread_id, role, content, timestamp)
            VALUES ('thr_legacy_1', 'user', 'Build boiler drum level screen', '2026-01-01T00:00:00Z');
            """
        )
        conn.commit()
    finally:
        conn.close()

    # First open migrates legacy DB without data loss
    store1 = SqliteMemoryStore(legacy_db)
    try:
        legacy = store1.get_thread("thr_legacy_1")
        assert legacy is not None
        assert legacy["title"] == "Legacy Boiler Screen"
        assert legacy["project_id"] == "proj_legacy"
        assert legacy["is_pinned"] is False
        assert legacy["message_count"] == 1
        assert len(store1.get_thread_messages("thr_legacy_1")) == 1

        pinned = store1.update_thread("thr_legacy_1", is_pinned=True)
        assert pinned is not None
        assert pinned["is_pinned"] is True
    finally:
        store1.close()

    # Second open is idempotent and preserves migrated pin state
    store2 = SqliteMemoryStore(legacy_db)
    try:
        migrated = store2.get_thread("thr_legacy_1")
        assert migrated is not None
        assert migrated["is_pinned"] is True
        assert migrated["title"] == "Legacy Boiler Screen"
    finally:
        store2.close()
