-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: core / 001_core_kernel.sql
-- Scope: Exact 17 Core Kernel tables from Enterprise ERD v2
-- =============================================================================

-- 1. core_projects
CREATE TABLE IF NOT EXISTS core_projects (
  id UUID PRIMARY KEY,
  project_slug VARCHAR(80) UNIQUE NOT NULL,
  name VARCHAR(160) NOT NULL,
  project_type VARCHAR(40) NOT NULL DEFAULT 'industrial',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  tag_limit INTEGER CHECK (tag_limit IS NULL OR tag_limit > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

-- 2. core_app_branding
CREATE TABLE IF NOT EXISTS core_app_branding (
  project_id UUID PRIMARY KEY REFERENCES core_projects(id) ON DELETE CASCADE,
  app_title VARCHAR(120),
  logo_sha256 VARCHAR(64),
  logo_mime_type VARCHAR(60),
  theme_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at_ms BIGINT NOT NULL
);

-- 3. core_installed_modules
CREATE TABLE IF NOT EXISTS core_installed_modules (
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  module_key VARCHAR(60) NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('ACTIVE', 'DISABLED', 'ARCHIVED')),
  schema_version INTEGER NOT NULL DEFAULT 1,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  installed_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (project_id, module_key)
);

-- 4. core_schema_migrations
CREATE TABLE IF NOT EXISTS core_schema_migrations (
  module_key VARCHAR(60) NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  checksum_sha256 VARCHAR(64) NOT NULL,
  applied_at_ms BIGINT NOT NULL,
  PRIMARY KEY (module_key, version)
);

-- 5. core_entitlement_grants
CREATE TABLE IF NOT EXISTS core_entitlement_grants (
  grant_id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  grant_type VARCHAR(20) NOT NULL CHECK (grant_type IN ('base', 'unlock')),
  payload_json TEXT NOT NULL,
  signature_ed25519 TEXT NOT NULL,
  issued_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT
);

CREATE INDEX IF NOT EXISTS idx_core_entitlement_grants_project
  ON core_entitlement_grants (project_id, issued_at_ms DESC);

-- 6. core_asset_nodes
CREATE TABLE IF NOT EXISTS core_asset_nodes (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES core_asset_nodes(id) ON DELETE RESTRICT,
  node_type VARCHAR(30) NOT NULL CHECK (node_type IN ('site', 'area', 'line', 'equipment')),
  node_code VARCHAR(60) NOT NULL,
  node_path VARCHAR(300) NOT NULL,
  name VARCHAR(160) NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  deleted_at_ms BIGINT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_core_asset_nodes_active_path
  ON core_asset_nodes (project_id, node_path)
  WHERE deleted_at_ms IS NULL;

CREATE INDEX IF NOT EXISTS idx_core_asset_nodes_project_parent
  ON core_asset_nodes (project_id, parent_id);

-- 7. core_devices
CREATE TABLE IF NOT EXISTS core_devices (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  asset_node_id UUID REFERENCES core_asset_nodes(id) ON DELETE SET NULL,
  device_key VARCHAR(100) NOT NULL,
  display_name VARCHAR(160) NOT NULL,
  device_type VARCHAR(60),
  brand VARCHAR(100),
  model VARCHAR(120),
  protocol_code VARCHAR(60) NOT NULL,
  transport_kind VARCHAR(20) NOT NULL CHECK (transport_kind IN ('tcp', 'serial', 'broker', 'native')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  config_status VARCHAR(20) NOT NULL DEFAULT 'incomplete' CHECK (config_status IN ('incomplete', 'complete')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  deleted_at_ms BIGINT,
  updated_at_ms BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_core_devices_active_key
  ON core_devices (project_id, lower(device_key))
  WHERE deleted_at_ms IS NULL;

CREATE INDEX IF NOT EXISTS idx_core_devices_project_asset
  ON core_devices (project_id, asset_node_id)
  WHERE deleted_at_ms IS NULL;

-- 8. core_device_tcp_endpoints
CREATE TABLE IF NOT EXISTS core_device_tcp_endpoints (
  device_id UUID PRIMARY KEY REFERENCES core_devices(id) ON DELETE CASCADE,
  host VARCHAR(255) NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  unit_id INTEGER,
  timeout_ms INTEGER NOT NULL DEFAULT 2000 CHECK (timeout_ms > 0),
  retries INTEGER NOT NULL DEFAULT 2 CHECK (retries >= 0),
  backoff_ms INTEGER NOT NULL DEFAULT 250 CHECK (backoff_ms >= 0)
);

-- 9. core_device_serial_endpoints
CREATE TABLE IF NOT EXISTS core_device_serial_endpoints (
  device_id UUID PRIMARY KEY REFERENCES core_devices(id) ON DELETE CASCADE,
  com_port VARCHAR(80) NOT NULL,
  baud_rate INTEGER NOT NULL CHECK (baud_rate > 0),
  data_bits SMALLINT NOT NULL DEFAULT 8 CHECK (data_bits IN (7, 8)),
  parity VARCHAR(12) NOT NULL DEFAULT 'none' CHECK (parity IN ('none', 'even', 'odd')),
  stop_bits SMALLINT NOT NULL DEFAULT 1 CHECK (stop_bits IN (1, 2)),
  slave_id INTEGER NOT NULL CHECK (slave_id BETWEEN 1 AND 247),
  inter_request_gap_ms INTEGER NOT NULL DEFAULT 20 CHECK (inter_request_gap_ms >= 0)
);

-- 10. core_device_broker_endpoints
CREATE TABLE IF NOT EXISTS core_device_broker_endpoints (
  device_id UUID PRIMARY KEY REFERENCES core_devices(id) ON DELETE CASCADE,
  endpoint_url VARCHAR(300) NOT NULL,
  auth_mode VARCHAR(30) NOT NULL DEFAULT 'anonymous',
  client_id VARCHAR(120),
  transport_options_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 11. core_tags
CREATE TABLE IF NOT EXISTS core_tags (
  tag_id BIGSERIAL PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES core_devices(id) ON DELETE CASCADE,
  asset_node_id UUID REFERENCES core_asset_nodes(id) ON DELETE SET NULL,
  tag_key VARCHAR(160) NOT NULL,
  display_name VARCHAR(180) NOT NULL,
  data_type VARCHAR(24) NOT NULL,
  unit VARCHAR(40),
  access_mode VARCHAR(20) NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read', 'write', 'read_write')),
  scale DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  offset_val DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  write_min DOUBLE PRECISION,
  write_max DOUBLE PRECISION,
  max_step_delta DOUBLE PRECISION CHECK (max_step_delta IS NULL OR max_step_delta > 0),
  write_confirm_required BOOLEAN NOT NULL DEFAULT false,
  interlock_tag_id BIGINT REFERENCES core_tags(tag_id) ON DELETE SET NULL,
  poll_ms INTEGER NOT NULL DEFAULT 1000 CHECK (poll_ms >= 100),
  enabled BOOLEAN NOT NULL DEFAULT true,
  deleted_at_ms BIGINT,
  CHECK (write_min IS NULL OR write_max IS NULL OR write_min <= write_max)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_core_tags_active_key
  ON core_tags (project_id, lower(tag_key))
  WHERE deleted_at_ms IS NULL;

CREATE INDEX IF NOT EXISTS idx_core_tags_project_device
  ON core_tags (project_id, device_id);

-- 12. core_tag_revisions
CREATE TABLE IF NOT EXISTS core_tag_revisions (
  id BIGSERIAL PRIMARY KEY,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  valid_from_ms BIGINT NOT NULL,
  valid_to_ms BIGINT,
  tag_key VARCHAR(160) NOT NULL,
  unit VARCHAR(40),
  scale DOUBLE PRECISION NOT NULL,
  offset_val DOUBLE PRECISION NOT NULL,
  data_type VARCHAR(24) NOT NULL,
  changed_by_user_id UUID,
  CHECK (valid_to_ms IS NULL OR valid_to_ms >= valid_from_ms)
);

CREATE INDEX IF NOT EXISTS idx_core_tag_revisions_tag_valid_from
  ON core_tag_revisions (tag_id, valid_from_ms DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_core_tag_revisions_active
  ON core_tag_revisions (tag_id)
  WHERE valid_to_ms IS NULL;

-- 13. core_tag_protocol_bindings
CREATE TABLE IF NOT EXISTS core_tag_protocol_bindings (
  tag_id BIGINT PRIMARY KEY REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  protocol_code VARCHAR(60) NOT NULL,
  address_expr VARCHAR(240) NOT NULL,
  byte_order VARCHAR(20) NOT NULL DEFAULT 'big_endian',
  word_swap BOOLEAN NOT NULL DEFAULT false,
  driver_fields_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 14. core_tag_modbus_bindings
CREATE TABLE IF NOT EXISTS core_tag_modbus_bindings (
  tag_id BIGINT PRIMARY KEY REFERENCES core_tag_protocol_bindings(tag_id) ON DELETE CASCADE,
  memory_area VARCHAR(24) NOT NULL CHECK (memory_area IN ('coil', 'discrete', 'input', 'holding')),
  wire_address INTEGER NOT NULL CHECK (wire_address >= 0),
  read_fc SMALLINT,
  write_fc SMALLINT,
  bit_offset SMALLINT CHECK (bit_offset IS NULL OR bit_offset BETWEEN 0 AND 15)
);

-- 15. core_feature_tag_access
CREATE TABLE IF NOT EXISTS core_feature_tag_access (
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  module_key VARCHAR(60) NOT NULL,
  tag_id BIGINT NOT NULL REFERENCES core_tags(tag_id) ON DELETE CASCADE,
  allowed BOOLEAN NOT NULL DEFAULT true,
  source_grant_id UUID REFERENCES core_entitlement_grants(grant_id) ON DELETE SET NULL,
  PRIMARY KEY (project_id, module_key, tag_id)
);

-- 16. core_custom_field_defs
CREATE TABLE IF NOT EXISTS core_custom_field_defs (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  entity_type VARCHAR(32) NOT NULL CHECK (entity_type IN ('device', 'tag', 'asset_node', 'alarm_rule', 'recipe')),
  field_key VARCHAR(64) NOT NULL,
  label VARCHAR(100) NOT NULL,
  value_type VARCHAR(20) NOT NULL CHECK (value_type IN ('text', 'number', 'boolean', 'date', 'enum')),
  allowed_values_json JSONB,
  is_required BOOLEAN NOT NULL DEFAULT false,
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at_ms BIGINT NOT NULL,
  UNIQUE (project_id, entity_type, field_key)
);

-- 17. core_custom_field_values
CREATE TABLE IF NOT EXISTS core_custom_field_values (
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  entity_type VARCHAR(32) NOT NULL,
  field_def_id UUID NOT NULL REFERENCES core_custom_field_defs(id) ON DELETE CASCADE,
  entity_id VARCHAR(64) NOT NULL,
  value_text TEXT,
  value_num DOUBLE PRECISION,
  value_bool BOOLEAN,
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (project_id, entity_type, field_def_id, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_custom_field_filter
  ON core_custom_field_values (project_id, entity_type, field_def_id, value_text);

CREATE INDEX IF NOT EXISTS idx_custom_field_entity
  ON core_custom_field_values (project_id, entity_type, entity_id);
