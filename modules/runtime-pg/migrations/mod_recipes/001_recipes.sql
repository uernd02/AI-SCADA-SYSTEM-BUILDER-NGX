-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_recipes / 001_recipes.sql
-- Scope: Exact 5 ISA-88 Recipe & Batch Execution tables
-- Note: approved_by_user_id and started_by_user_id are intentionally soft UUID
--       columns (zero hard FK to auth_users) so mod_recipes operates standalone
--       without mod_auth.
-- =============================================================================

-- 1. recipe_templates
CREATE TABLE IF NOT EXISTS recipe_templates (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  code VARCHAR(60) NOT NULL,
  name VARCHAR(160) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at_ms BIGINT NOT NULL,
  UNIQUE (project_id, code)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recipe_templates_code
  ON recipe_templates (project_id, lower(code));

-- 2. recipe_versions
CREATE TABLE IF NOT EXISTS recipe_versions (
  id UUID PRIMARY KEY,
  recipe_id UUID NOT NULL REFERENCES recipe_templates(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'RETIRED')),
  approved_by_user_id UUID,
  created_at_ms BIGINT NOT NULL,
  UNIQUE (recipe_id, version_no)
);

-- 3. recipe_items
CREATE TABLE IF NOT EXISTS recipe_items (
  id UUID PRIMARY KEY,
  recipe_version_id UUID NOT NULL REFERENCES recipe_versions(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  target_value VARCHAR(120) NOT NULL,
  min_tolerance DOUBLE PRECISION,
  max_tolerance DOUBLE PRECISION,
  step_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_recipe_items_version_order
  ON recipe_items (recipe_version_id, step_order);

-- 4. recipe_executions
CREATE TABLE IF NOT EXISTS recipe_executions (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  recipe_version_id UUID NOT NULL REFERENCES recipe_versions(id) ON DELETE RESTRICT,
  batch_code VARCHAR(80) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'VERIFIED', 'FAILED', 'ABORTED')),
  started_by_user_id UUID,
  started_at_ms BIGINT NOT NULL,
  ended_at_ms BIGINT
);

CREATE INDEX IF NOT EXISTS idx_recipe_executions_project_started
  ON recipe_executions (project_id, started_at_ms DESC);

-- 5. recipe_execution_steps
CREATE TABLE IF NOT EXISTS recipe_execution_steps (
  id UUID PRIMARY KEY,
  execution_id UUID NOT NULL REFERENCES recipe_executions(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE RESTRICT,
  step_order INTEGER NOT NULL DEFAULT 0,
  written_value VARCHAR(120) NOT NULL,
  verified_feedback_value VARCHAR(120),
  step_status VARCHAR(20) NOT NULL CHECK (step_status IN ('OK', 'MISMATCH', 'TIMEOUT', 'ERROR')),
  executed_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recipe_execution_steps_exec_order
  ON recipe_execution_steps (execution_id, step_order);
