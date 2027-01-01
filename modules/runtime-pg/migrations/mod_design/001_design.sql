-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_design / 001_design.sql
-- Scope: Exact 4 2D/3D Design & HMI Canvas tables
-- Note: Zero hard FKs to other optional modules (only Core Kernel core_projects,
--       core_tags, and intra-module tables).
-- =============================================================================

-- 1. design_scenes
CREATE TABLE IF NOT EXISTS design_scenes (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  dimension VARCHAR(8) NOT NULL CHECK (dimension IN ('2d', '3d')),
  is_default BOOLEAN NOT NULL DEFAULT false,
  viewport_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_design_scenes_project
  ON design_scenes (project_id, updated_at_ms DESC);

-- 2. design_assets
CREATE TABLE IF NOT EXISTS design_assets (
  sha256 VARCHAR(64) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('glb', 'svg', 'png', 'hdr')),
  mime_type VARCHAR(80) NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  relative_path VARCHAR(260) NOT NULL
);

-- 3. design_nodes
CREATE TABLE IF NOT EXISTS design_nodes (
  id UUID PRIMARY KEY,
  scene_id UUID NOT NULL REFERENCES design_scenes(id) ON DELETE CASCADE,
  asset_sha256 VARCHAR(64) REFERENCES design_assets(sha256) ON DELETE SET NULL,
  node_type VARCHAR(40) NOT NULL,
  label VARCHAR(120),
  transform_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  style_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_design_nodes_scene
  ON design_nodes (scene_id);

-- 4. design_tag_bindings
CREATE TABLE IF NOT EXISTS design_tag_bindings (
  id UUID PRIMARY KEY,
  node_id UUID NOT NULL REFERENCES design_nodes(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  property_name VARCHAR(40) NOT NULL,
  mapping_expr_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_design_tag_bindings_node
  ON design_tag_bindings (node_id);

CREATE INDEX IF NOT EXISTS idx_design_tag_bindings_tag
  ON design_tag_bindings (tag_id);
