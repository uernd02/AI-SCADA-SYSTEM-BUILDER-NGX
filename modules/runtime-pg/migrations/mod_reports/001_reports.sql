-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_reports / 001_reports.sql
-- Scope: Exact 3 Reporting & Scheduled Export tables
-- Note: generated_by_user_id is intentionally a soft UUID column (zero hard FK
--       to auth_users) so mod_reports operates standalone without mod_auth.
-- =============================================================================

-- 1. report_templates
CREATE TABLE IF NOT EXISTS report_templates (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  report_kind VARCHAR(32) NOT NULL CHECK (report_kind IN ('operational', 'alarm', 'event', 'scheduler', 'final_combined')),
  sections_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_templates_project_kind
  ON report_templates (project_id, report_kind, updated_at_ms DESC);

-- 2. report_schedules
CREATE TABLE IF NOT EXISTS report_schedules (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  template_id UUID NOT NULL REFERENCES report_templates(id) ON DELETE CASCADE,
  cron_expr VARCHAR(80) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  output_format VARCHAR(16) NOT NULL DEFAULT 'pdf' CHECK (output_format IN ('pdf', 'csv', 'html', 'json')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  next_run_ms BIGINT,
  last_run_ms BIGINT,
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_schedules_project_enabled
  ON report_schedules (project_id, enabled, next_run_ms);

-- 3. report_runs
CREATE TABLE IF NOT EXISTS report_runs (
  id UUID PRIMARY KEY,
  template_id UUID NOT NULL REFERENCES report_templates(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES report_schedules(id) ON DELETE SET NULL,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  trigger_type VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual', 'scheduled')),
  generated_by_user_id UUID,
  window_from_ms BIGINT NOT NULL,
  window_to_ms BIGINT NOT NULL,
  format VARCHAR(16) NOT NULL CHECK (format IN ('pdf', 'csv', 'html', 'json')),
  status VARCHAR(16) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'READY', 'FAILED')),
  artifact_path VARCHAR(260),
  artifact_sha256 VARCHAR(64),
  summary_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_runs_project_created
  ON report_runs (project_id, created_at_ms DESC);
