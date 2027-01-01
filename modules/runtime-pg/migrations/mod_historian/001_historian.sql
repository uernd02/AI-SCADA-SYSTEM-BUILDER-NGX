-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_historian / 001_historian.sql
-- Scope: Historian module metadata, window samples, quality gaps & rollups
--        (7 non-hypertable tables; 8th table `hist_samples` created in postMigrate.mjs)
-- =============================================================================

-- 1. hist_storage_policies
CREATE TABLE IF NOT EXISTS hist_storage_policies (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  policy_name VARCHAR(120) NOT NULL,
  storage_mode VARCHAR(30) NOT NULL CHECK (storage_mode IN ('periodic', 'cov_only', 'cov_with_heartbeat', 'disabled')),
  interval_ms BIGINT NOT NULL CHECK (interval_ms BETWEEN 100 AND 31622400000),
  cov_deadband DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (cov_deadband >= 0),
  sample_strategy VARCHAR(30) NOT NULL DEFAULT 'instant_snapshot' CHECK (sample_strategy IN ('instant_snapshot', 'window_min_max_avg')),
  retention_days INTEGER NOT NULL DEFAULT 90 CHECK (retention_days >= 1),
  rollup_1m_enabled BOOLEAN NOT NULL DEFAULT true,
  rollup_1h_enabled BOOLEAN NOT NULL DEFAULT true,
  rollup_1d_enabled BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at_ms BIGINT NOT NULL,
  UNIQUE (project_id, policy_name)
);

-- 2. hist_policy_assignments
CREATE TABLE IF NOT EXISTS hist_policy_assignments (
  target_type VARCHAR(20) NOT NULL CHECK (target_type IN ('project', 'asset_node', 'device', 'tag')),
  target_id VARCHAR(64) NOT NULL,
  policy_id UUID NOT NULL REFERENCES hist_storage_policies(id) ON DELETE CASCADE,
  assigned_at_ms BIGINT NOT NULL,
  PRIMARY KEY (target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_hist_policy_assignments_policy
  ON hist_policy_assignments (policy_id);

-- 3. hist_window_samples
CREATE TABLE IF NOT EXISTS hist_window_samples (
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  window_start_ms BIGINT NOT NULL,
  window_end_ms BIGINT NOT NULL,
  policy_id UUID REFERENCES hist_storage_policies(id) ON DELETE SET NULL,
  sample_count INTEGER NOT NULL CHECK (sample_count >= 0),
  min_val DOUBLE PRECISION,
  max_val DOUBLE PRECISION,
  avg_val DOUBLE PRECISION,
  last_val DOUBLE PRECISION,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_id, window_start_ms),
  CHECK (window_end_ms >= window_start_ms)
);

-- 4. hist_quality_gaps
CREATE TABLE IF NOT EXISTS hist_quality_gaps (
  id BIGSERIAL PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  device_id UUID REFERENCES core_devices(id) ON DELETE CASCADE,
  gap_start_ms BIGINT NOT NULL,
  gap_end_ms BIGINT,
  reason_code VARCHAR(32) NOT NULL CHECK (reason_code IN ('COMM_LOST', 'RUNTIME_STOPPED', 'MAINT'))
);

CREATE INDEX IF NOT EXISTS idx_hist_quality_gaps_project_device_start
  ON hist_quality_gaps (project_id, device_id, gap_start_ms DESC);

-- 5. hist_rollups_1m
CREATE TABLE IF NOT EXISTS hist_rollups_1m (
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  bucket_ms BIGINT NOT NULL,
  sample_count INTEGER NOT NULL,
  min_val DOUBLE PRECISION,
  max_val DOUBLE PRECISION,
  avg_val DOUBLE PRECISION,
  last_val DOUBLE PRECISION,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_id, bucket_ms)
);

-- 6. hist_rollups_1h
CREATE TABLE IF NOT EXISTS hist_rollups_1h (
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  bucket_ms BIGINT NOT NULL,
  sample_count INTEGER NOT NULL,
  min_val DOUBLE PRECISION,
  max_val DOUBLE PRECISION,
  avg_val DOUBLE PRECISION,
  last_val DOUBLE PRECISION,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_id, bucket_ms)
);

-- 7. hist_rollups_1d
CREATE TABLE IF NOT EXISTS hist_rollups_1d (
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  bucket_ms BIGINT NOT NULL,
  sample_count INTEGER NOT NULL,
  min_val DOUBLE PRECISION,
  max_val DOUBLE PRECISION,
  avg_val DOUBLE PRECISION,
  last_val DOUBLE PRECISION,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_id, bucket_ms)
);
