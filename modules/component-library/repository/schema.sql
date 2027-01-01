-- Dedicated SQLite schema for the Component Library module (ngx-components.sqlite).
-- Binary asset blobs are NEVER stored inside SQLite; only SHA-256 content addresses and refcounts live here.

CREATE TABLE IF NOT EXISTS component_categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS components (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category_id TEXT NOT NULL,
  isa_role TEXT NOT NULL DEFAULT 'generic',
  description TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  manufacturer TEXT NOT NULL DEFAULT '',
  model_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  is_starter INTEGER NOT NULL DEFAULT 0,
  default_width REAL NOT NULL DEFAULT 120,
  default_height REAL NOT NULL DEFAULT 120,
  default_depth REAL NOT NULL DEFAULT 120,
  asset_3d_sha256 TEXT,
  asset_3d_filename TEXT,
  asset_3d_bytes INTEGER,
  asset_2d_sha256 TEXT,
  asset_2d_filename TEXT,
  asset_2d_bytes INTEGER,
  asset_thumb_sha256 TEXT,
  asset_thumb_filename TEXT,
  asset_thumb_bytes INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id) REFERENCES component_categories(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_components_category_id ON components(category_id);
CREATE INDEX IF NOT EXISTS idx_components_isa_role ON components(isa_role);
CREATE INDEX IF NOT EXISTS idx_components_status ON components(status);
CREATE INDEX IF NOT EXISTS idx_components_slug ON components(slug);

CREATE TABLE IF NOT EXISTS component_ports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  component_id TEXT NOT NULL,
  port_key TEXT NOT NULL,
  label TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'bidirectional',
  medium TEXT NOT NULL DEFAULT 'generic',
  position_2d_json TEXT,
  position_3d_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(component_id, port_key),
  FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_component_ports_component ON component_ports(component_id, sort_order);

CREATE TABLE IF NOT EXISTS component_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  component_id TEXT NOT NULL,
  part_key TEXT NOT NULL,
  label TEXT NOT NULL,
  target_node TEXT,
  svg_element_id TEXT,
  animation_type TEXT NOT NULL DEFAULT 'color',
  default_state TEXT NOT NULL DEFAULT 'idle',
  tag_role TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(component_id, part_key),
  FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_component_parts_component ON component_parts(component_id, sort_order);

CREATE TABLE IF NOT EXISTS component_tag_contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  component_id TEXT NOT NULL,
  role TEXT NOT NULL,
  label TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'number',
  unit TEXT NOT NULL DEFAULT '',
  required INTEGER NOT NULL DEFAULT 0,
  access TEXT NOT NULL DEFAULT 'read',
  match_patterns_json TEXT NOT NULL DEFAULT '[]',
  default_range_json TEXT,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(component_id, role),
  FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_component_tag_contracts_component ON component_tag_contracts(component_id, sort_order);

CREATE TABLE IF NOT EXISTS asset_blobs_ref (
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  ext TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  ref_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, sha256)
);

CREATE TABLE IF NOT EXISTS seed_state (
  seed_key TEXT PRIMARY KEY,
  seeded_at TEXT NOT NULL,
  version TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE IF NOT EXISTS components_fts USING fts5(
  component_id UNINDEXED,
  name,
  slug,
  description,
  isa_role,
  keywords,
  category_name,
  contract_roles,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS plant_templates (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  industry TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  default_view_mode TEXT NOT NULL DEFAULT 'split',
  isa_profile TEXT NOT NULL DEFAULT 'isa101_high_perf',
  template_json TEXT NOT NULL,
  is_starter INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plant_templates_category ON plant_templates(category);
CREATE INDEX IF NOT EXISTS idx_plant_templates_slug ON plant_templates(slug);
