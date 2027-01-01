-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_scheduler / 001_scheduler.sql
-- Scope: Exact 5 Safety Scheduler tables
-- Note: Zero foreign keys to other optional modules (only Core core_projects, core_tags).
-- =============================================================================

-- 1. sched_calendars
CREATE TABLE IF NOT EXISTS sched_calendars (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sched_calendars_project
  ON sched_calendars (project_id);

-- 2. sched_calendar_exceptions
CREATE TABLE IF NOT EXISTS sched_calendar_exceptions (
  id UUID PRIMARY KEY,
  calendar_id UUID NOT NULL REFERENCES sched_calendars(id) ON DELETE CASCADE,
  exception_date VARCHAR(10) NOT NULL CHECK (exception_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  kind VARCHAR(28) NOT NULL CHECK (kind IN ('holiday', 'maintenance_blackout', 'special_run')),
  note VARCHAR(160),
  UNIQUE (calendar_id, exception_date)
);

-- 3. sched_jobs
CREATE TABLE IF NOT EXISTS sched_jobs (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  calendar_id UUID REFERENCES sched_calendars(id) ON DELETE SET NULL,
  name VARCHAR(160) NOT NULL,
  cron_or_rrule VARCHAR(120) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  misfire_policy VARCHAR(24) NOT NULL DEFAULT 'skip' CHECK (misfire_policy IN ('skip', 'run_immediately', 'run_once')),
  misfire_grace_ms INTEGER NOT NULL DEFAULT 60000 CHECK (misfire_grace_ms >= 0),
  condition_tag_id BIGINT REFERENCES core_tags(tag_id) ON DELETE SET NULL,
  condition_op VARCHAR(16) CHECK (condition_op IS NULL OR condition_op IN ('gt', 'gte', 'lt', 'lte', 'eq', 'neq')),
  condition_value VARCHAR(120),
  enabled BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  next_run_ms BIGINT,
  deleted_at_ms BIGINT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sched_jobs_active_name
  ON sched_jobs (project_id, lower(name))
  WHERE deleted_at_ms IS NULL;

CREATE INDEX IF NOT EXISTS idx_sched_jobs_project_enabled_next_run
  ON sched_jobs (project_id, enabled, next_run_ms)
  WHERE deleted_at_ms IS NULL;

-- 4. sched_job_actions
CREATE TABLE IF NOT EXISTS sched_job_actions (
  id UUID PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES sched_jobs(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  target_value VARCHAR(120) NOT NULL,
  verify_tag_id BIGINT REFERENCES core_tags(tag_id) ON DELETE SET NULL,
  timeout_ms INTEGER NOT NULL DEFAULT 5000 CHECK (timeout_ms > 0),
  step_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sched_job_actions_job_order
  ON sched_job_actions (job_id, step_order);

-- 5. sched_runs
CREATE TABLE IF NOT EXISTS sched_runs (
  id UUID PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES sched_jobs(id) ON DELETE CASCADE,
  job_revision INTEGER NOT NULL,
  scheduled_ms BIGINT NOT NULL,
  started_ms BIGINT,
  ended_ms BIGINT,
  outcome VARCHAR(32) NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILED', 'SKIPPED_HOLIDAY', 'SKIPPED_INTERLOCK', 'MISFIRED', 'TIMEOUT')),
  detail_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (job_id, job_revision, scheduled_ms)
);

CREATE INDEX IF NOT EXISTS idx_sched_runs_job_scheduled
  ON sched_runs (job_id, scheduled_ms DESC);
