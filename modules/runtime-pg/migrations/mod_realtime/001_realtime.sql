-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_realtime / 001_realtime.sql
-- Scope: Real-Time Dashboard module (1 table)
-- =============================================================================

-- 1. rt_dashboard_pins
CREATE TABLE IF NOT EXISTS rt_dashboard_pins (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  group_name VARCHAR(80) NOT NULL DEFAULT 'default',
  display_order INTEGER NOT NULL DEFAULT 0,
  widget_options_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_rt_dashboard_pins_project_group_order
  ON rt_dashboard_pins (project_id, group_name, display_order);
