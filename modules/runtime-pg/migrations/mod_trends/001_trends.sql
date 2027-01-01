-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_trends / 001_trends.sql
-- Scope: Trends module (2 tables)
-- =============================================================================

-- 1. trend_views
CREATE TABLE IF NOT EXISTS trend_views (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  mode VARCHAR(20) NOT NULL DEFAULT 'multi' CHECK (mode IN ('single', 'multi', 'live')),
  default_range VARCHAR(20) NOT NULL DEFAULT '1h',
  created_by_user_id UUID,
  updated_at_ms BIGINT NOT NULL
);

-- 2. trend_pens
CREATE TABLE IF NOT EXISTS trend_pens (
  id UUID PRIMARY KEY,
  trend_view_id UUID NOT NULL REFERENCES trend_views(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  color_hex VARCHAR(16),
  y_axis_group VARCHAR(32) NOT NULL DEFAULT 'left',
  display_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_trend_pens_view_order
  ON trend_pens (trend_view_id, display_order);
