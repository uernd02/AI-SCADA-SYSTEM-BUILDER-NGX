-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_ngx_ai / 002_ngx_ai_settings_meta.sql
-- Scope: Additive settings revision/test metadata on ai_provider_settings
--        and per-user conversation lookup index on ai_conversations.
-- Contract: Preserves EXACTLY 4 tables in mod_ngx_ai (64 total / 50 active).
-- Note: updated_by_user_id is intentionally a soft UUID column (zero FK to auth_users)
--       so mod_ngx_ai remains standalone with zero sideways cross-module FKs.
-- =============================================================================

ALTER TABLE ai_provider_settings
  ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  ADD COLUMN IF NOT EXISTS tested_at_ms BIGINT,
  ADD COLUMN IF NOT EXISTS test_message TEXT,
  ADD COLUMN IF NOT EXISTS updated_by_user_id UUID;

CREATE INDEX IF NOT EXISTS idx_ai_conversations_project_owner_created
  ON ai_conversations (project_id, owner_user_id, created_at_ms DESC);
