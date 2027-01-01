-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_ngx_ai / 001_ngx_ai.sql
-- Scope: Exact 4 NGX AI Assistant & Tag Knowledge tables
-- Note: owner_user_id and executed_by_user_id are intentionally soft UUID columns
--       (zero hard FK to auth_users) so mod_ngx_ai operates standalone without mod_auth.
-- =============================================================================

-- 1. ai_provider_settings
CREATE TABLE IF NOT EXISTS ai_provider_settings (
  project_id UUID PRIMARY KEY REFERENCES core_projects(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL,
  model VARCHAR(80) NOT NULL,
  encrypted_secret TEXT NOT NULL,
  encryption_key_version INTEGER NOT NULL DEFAULT 1 CHECK (encryption_key_version > 0),
  encryption_alg VARCHAR(32) NOT NULL DEFAULT 'aes-256-gcm',
  test_ok BOOLEAN,
  updated_at_ms BIGINT NOT NULL
);

-- 2. ai_tag_knowledge
CREATE TABLE IF NOT EXISTS ai_tag_knowledge (
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  engineering_notes TEXT NOT NULL DEFAULT '',
  operational_context TEXT NOT NULL DEFAULT '',
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (project_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_tag_knowledge_fts
  ON ai_tag_knowledge
  USING gin(to_tsvector('simple', coalesce(engineering_notes, '') || ' ' || coalesce(operational_context, '')));

-- 3. ai_conversations
CREATE TABLE IF NOT EXISTS ai_conversations (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  owner_user_id UUID,
  title VARCHAR(180) NOT NULL,
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_project_created
  ON ai_conversations (project_id, created_at_ms DESC);

-- 4. ai_messages
CREATE TABLE IF NOT EXISTS ai_messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  executed_by_user_id UUID,
  role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  evidence_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_scope_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_used VARCHAR(80),
  prompt_tokens INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens INTEGER CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation_id
  ON ai_messages (conversation_id, id ASC);
