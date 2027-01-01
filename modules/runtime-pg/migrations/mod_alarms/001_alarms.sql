-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_alarms / 001_alarms.sql
-- Scope: Exact 4 ISA-18.2 Alarm Management tables
-- Note: acked_by_user_id and actor_user_id are intentionally soft UUID columns
--       (zero hard FK to auth_users) so mod_alarms operates standalone without mod_auth.
-- =============================================================================

-- 1. alarm_rules
CREATE TABLE IF NOT EXISTS alarm_rules (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  rule_name VARCHAR(160) NOT NULL,
  alarm_class VARCHAR(40) NOT NULL DEFAULT 'Process',
  alarm_group VARCHAR(80) NOT NULL DEFAULT 'general',
  limit_type VARCHAR(16) NOT NULL DEFAULT 'HI' CHECK (limit_type IN ('HIHI', 'HI', 'LO', 'LOLO', 'STATE', 'ROC', 'DEV')),
  operator VARCHAR(16) NOT NULL CHECK (operator IN ('gt', 'gte', 'lt', 'lte', 'eq', 'neq')),
  threshold_num DOUBLE PRECISION,
  threshold_text VARCHAR(160),
  deadband DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (deadband >= 0),
  on_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (on_delay_ms >= 0),
  off_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (off_delay_ms >= 0),
  chatter_window_sec INTEGER NOT NULL DEFAULT 60 CHECK (chatter_window_sec >= 0),
  chatter_max_count INTEGER NOT NULL DEFAULT 5 CHECK (chatter_max_count >= 0),
  priority VARCHAR(16) NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
  ack_required BOOLEAN NOT NULL DEFAULT true,
  latching BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alarm_rules_project_tag
  ON alarm_rules (project_id, tag_id);

-- 2. alarm_events
CREATE TABLE IF NOT EXISTS alarm_events (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  rule_id UUID NOT NULL REFERENCES alarm_rules(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  rule_name_snapshot VARCHAR(160) NOT NULL,
  alarm_class VARCHAR(40) NOT NULL,
  limit_type VARCHAR(16) NOT NULL,
  priority VARCHAR(16) NOT NULL,
  trigger_value TEXT,
  raised_at_ms BIGINT NOT NULL,
  cleared_at_ms BIGINT,
  acked_at_ms BIGINT,
  acked_by_user_id UUID,
  ack_note TEXT,
  source VARCHAR(40) NOT NULL DEFAULT 'runtime'
);

CREATE INDEX IF NOT EXISTS idx_alarm_events_project_raised
  ON alarm_events (project_id, raised_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_alarm_events_rule_raised
  ON alarm_events (rule_id, raised_at_ms DESC);

-- 3. alarm_active_state (created AFTER alarm_events so active_event_id FK resolves)
CREATE TABLE IF NOT EXISTS alarm_active_state (
  rule_id UUID PRIMARY KEY REFERENCES alarm_rules(id) ON DELETE CASCADE,
  active_event_id UUID REFERENCES alarm_events(id) ON DELETE SET NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'NORMAL' CHECK (state IN ('NORMAL', 'UNACK_ACTIVE', 'ACK_ACTIVE', 'UNACK_RTN')),
  suppression_state VARCHAR(28) NOT NULL DEFAULT 'NONE' CHECK (suppression_state IN ('NONE', 'SHELVED', 'SUPPRESSED_BY_DESIGN', 'OUT_OF_SERVICE')),
  is_chattering BOOLEAN NOT NULL DEFAULT false,
  chatter_count INTEGER NOT NULL DEFAULT 0,
  pending_since_ms BIGINT,
  shelved_until_ms BIGINT,
  updated_at_ms BIGINT NOT NULL
);

-- 4. alarm_suppression_log
CREATE TABLE IF NOT EXISTS alarm_suppression_log (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  rule_id UUID NOT NULL REFERENCES alarm_rules(id) ON DELETE CASCADE,
  action_type VARCHAR(28) NOT NULL CHECK (action_type IN ('SHELVE', 'UNSHELVE', 'OUT_OF_SERVICE', 'RETURN_TO_SERVICE')),
  actor_user_id UUID,
  actor_name_snapshot VARCHAR(120) NOT NULL,
  reason_code VARCHAR(40) NOT NULL,
  reason_text TEXT,
  started_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT,
  ended_at_ms BIGINT
);

CREATE INDEX IF NOT EXISTS idx_alarm_suppression_log_project_rule_started
  ON alarm_suppression_log (project_id, rule_id, started_at_ms DESC);
