-- Dedicated Projects SQLite Database Schema (data/ngx-projects.sqlite)
-- Completely separate from the Device Knowledge Catalogue database (data/ngx3-state.sqlite).
-- Adapted from AI-scada-system-builder-2 (server/projects/schema.sql & server/device-config/schema.sql).

CREATE TABLE IF NOT EXISTS ngx_builder_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  type TEXT NOT NULL DEFAULT 'SCADA' CHECK (length(trim(type)) BETWEEN 1 AND 160),
  design_mode TEXT NOT NULL DEFAULT 'SCADA',
  tag_limit INTEGER CHECK (tag_limit IS NULL OR (tag_limit >= 1 AND tag_limit <= 100000)),
  parent_project_id TEXT REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  sub_scada_order INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_builder_projects_updated
  ON ngx_builder_projects(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_builder_projects_parent
  ON ngx_builder_projects(parent_project_id, sub_scada_order);

CREATE TABLE IF NOT EXISTS ngx_sub_scada_device_links (
  main_project_id TEXT NOT NULL REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  sub_scada_id TEXT NOT NULL REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  main_device_id TEXT NOT NULL,
  sub_device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (sub_scada_id, main_device_id)
);

CREATE INDEX IF NOT EXISTS idx_ngx_sub_scada_device_links_main
  ON ngx_sub_scada_device_links(main_project_id, main_device_id);

CREATE TABLE IF NOT EXISTS ngx_builder_builds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  zip BLOB,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_builder_builds_project
  ON ngx_builder_builds(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ngx_project_communication (
  project_id TEXT PRIMARY KEY REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL DEFAULT '{"version":1,"devices":[],"mappings":[]}',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_project_device_configs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  catalog_model_id INTEGER,
  catalog_profile_id INTEGER,
  device_name TEXT NOT NULL CHECK (length(trim(device_name)) BETWEEN 1 AND 160),
  device_type TEXT CHECK (device_type IS NULL OR length(trim(device_type)) BETWEEN 1 AND 160),
  brand TEXT CHECK (brand IS NULL OR length(trim(brand)) BETWEEN 1 AND 160),
  model TEXT CHECK (model IS NULL OR length(trim(model)) BETWEEN 1 AND 160),
  protocol TEXT,
  protocol_version TEXT,
  connection_json TEXT NOT NULL DEFAULT '{}',
  slave_id INTEGER,
  baud_rate INTEGER,
  parity TEXT,
  stop_bits INTEGER,
  data_bits INTEGER,
  com_port TEXT CHECK (com_port IS NULL OR length(com_port) BETWEEN 1 AND 200),
  device_host TEXT CHECK (device_host IS NULL OR length(device_host) BETWEEN 1 AND 254),
  port INTEGER CHECK (port IS NULL OR (port >= 1 AND port <= 65535)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  response_timeout_ms INTEGER CHECK (response_timeout_ms IS NULL OR response_timeout_ms >= 0),
  inter_request_gap_ms INTEGER CHECK (inter_request_gap_ms IS NULL OR inter_request_gap_ms >= 0),
  read_retries INTEGER CHECK (read_retries IS NULL OR read_retries >= 0),
  backoff_ms INTEGER CHECK (backoff_ms IS NULL OR backoff_ms >= 0),
  configuration_status TEXT NOT NULL DEFAULT 'incomplete' CHECK (configuration_status IN ('incomplete', 'complete')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ngx_device_names
  ON ngx_project_device_configs(project_id, lower(device_name));

CREATE INDEX IF NOT EXISTS idx_ngx_device_project
  ON ngx_project_device_configs(project_id);

CREATE TABLE IF NOT EXISTS ngx_device_custom_columns (
  project_id TEXT NOT NULL REFERENCES ngx_builder_projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ngx_device_column_names
  ON ngx_device_custom_columns(project_id, lower(label));

CREATE TABLE IF NOT EXISTS ngx_device_custom_values (
  project_id TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES ngx_project_device_configs(id) ON DELETE CASCADE,
  column_id TEXT NOT NULL,
  value TEXT CHECK (value IS NULL OR length(value) <= 2000),
  PRIMARY KEY (project_id, device_id, column_id),
  FOREIGN KEY (project_id, column_id) REFERENCES ngx_device_custom_columns(project_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ngx_agent_settings (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'ollama',
  ollama_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
  ollama_model TEXT NOT NULL DEFAULT 'qwen2.5:3b',
  gemini_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  gemini_timeout_seconds INTEGER NOT NULL DEFAULT 90,
  gemini_fallback INTEGER NOT NULL DEFAULT 1 CHECK (gemini_fallback IN (0, 1)),
  openai_model TEXT NOT NULL DEFAULT 'gpt-4.1-mini',
  updated_at TEXT NOT NULL
);
