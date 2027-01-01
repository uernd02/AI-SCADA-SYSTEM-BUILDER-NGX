-- Dedicated SQLite WAL Schema for Build Design (2D/3D Studio)
-- Enforces strict referential integrity via ON DELETE CASCADE so deleting a single node
-- mathematically removes ONLY its own edges & bindings without affecting any other node.

CREATE TABLE IF NOT EXISTS design_scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  isa_profile TEXT NOT NULL DEFAULT 'isa101_high_perf',
  view_mode TEXT NOT NULL DEFAULT 'split',
  main_view_mode TEXT NOT NULL DEFAULT 'cards',
  grid_config_json TEXT NOT NULL DEFAULT '{}',
  active_revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_design_scenes_project
  ON design_scenes (project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS scene_layers (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  layer_key TEXT NOT NULL,
  name TEXT NOT NULL,
  elevation_m REAL NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(scene_id, layer_key),
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scene_layers_scene
  ON scene_layers (scene_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS scene_nodes (
  node_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  device_id TEXT,
  device_ids_json TEXT NOT NULL DEFAULT '[]',
  layer_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  pos2d_json TEXT NOT NULL DEFAULT '{}',
  transform3d_json TEXT NOT NULL DEFAULT '{}',
  style_overrides_json TEXT NOT NULL DEFAULT '{}',
  locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scene_nodes_scene
  ON scene_nodes (scene_id);

CREATE INDEX IF NOT EXISTS idx_scene_nodes_component
  ON scene_nodes (component_id);

CREATE INDEX IF NOT EXISTS idx_scene_nodes_device
  ON scene_nodes (scene_id, device_id);

CREATE TABLE IF NOT EXISTS scene_edges (
  edge_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  from_port_key TEXT NOT NULL DEFAULT 'out',
  to_node_id TEXT NOT NULL,
  to_port_key TEXT NOT NULL DEFAULT 'in',
  medium TEXT NOT NULL DEFAULT 'fluid',
  waypoints2d_json TEXT NOT NULL DEFAULT '[]',
  waypoints3d_json TEXT NOT NULL DEFAULT '[]',
  flow_tag_key TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE,
  FOREIGN KEY (from_node_id) REFERENCES scene_nodes(node_id) ON DELETE CASCADE,
  FOREIGN KEY (to_node_id) REFERENCES scene_nodes(node_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scene_edges_scene
  ON scene_edges (scene_id);

CREATE INDEX IF NOT EXISTS idx_scene_edges_from
  ON scene_edges (from_node_id);

CREATE INDEX IF NOT EXISTS idx_scene_edges_to
  ON scene_edges (to_node_id);

CREATE TABLE IF NOT EXISTS node_tag_bindings (
  binding_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  tag_key TEXT NOT NULL,
  part_key TEXT NOT NULL DEFAULT '',
  behavior_type TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  write_guard_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE,
  FOREIGN KEY (node_id) REFERENCES scene_nodes(node_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_node_tag_bindings_scene
  ON node_tag_bindings (scene_id);

CREATE INDEX IF NOT EXISTS idx_node_tag_bindings_node
  ON node_tag_bindings (node_id);

CREATE INDEX IF NOT EXISTS idx_node_tag_bindings_tag
  ON node_tag_bindings (scene_id, tag_key);

CREATE TABLE IF NOT EXISTS node_logic_rules (
  rule_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'control',
  trigger_event TEXT NOT NULL DEFAULT 'on_tag_change',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  rule_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE,
  FOREIGN KEY (node_id) REFERENCES scene_nodes(node_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_node_logic_rules_scene
  ON node_logic_rules (scene_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_node_logic_rules_node
  ON node_logic_rules (node_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS scene_revisions (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  revision_number INTEGER NOT NULL,
  author TEXT NOT NULL DEFAULT 'system',
  comment TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(scene_id, revision_number),
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scene_revisions_scene
  ON scene_revisions (scene_id, revision_number DESC);

-- Dynamic Zones & Sub-Pages (Single Source of Truth: links to scene_layers.id, NEVER duplicates nodes)
CREATE TABLE IF NOT EXISTS design_zones (
  zone_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  layer_id TEXT,
  zone_key TEXT NOT NULL,
  name TEXT NOT NULL,
  zone_order INTEGER NOT NULL DEFAULT 0,
  published_to_main INTEGER NOT NULL DEFAULT 0,
  main_pos2d_json TEXT NOT NULL DEFAULT '{}',
  main_transform3d_json TEXT NOT NULL DEFAULT '{}',
  card_config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(scene_id, zone_key),
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_design_zones_scene
  ON design_zones (scene_id, zone_order ASC);

-- Explicit ERD-style Inter-Zone Utility Trunks (merged at read time with edge-derived trunks)
CREATE TABLE IF NOT EXISTS zone_interlinks (
  link_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  from_zone_id TEXT NOT NULL,
  to_zone_id TEXT NOT NULL,
  medium TEXT NOT NULL DEFAULT 'fluid',
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE,
  FOREIGN KEY (from_zone_id) REFERENCES design_zones(zone_id) ON DELETE CASCADE,
  FOREIGN KEY (to_zone_id) REFERENCES design_zones(zone_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_zone_interlinks_scene
  ON zone_interlinks (scene_id);

-- Persistent ISA-18.2 / EEMUA 201 Alarm Acknowledgements (stops border blink on ack)
CREATE TABLE IF NOT EXISTS zone_alarm_acks (
  scene_id TEXT NOT NULL,
  alarm_key TEXT NOT NULL,
  acked_by TEXT NOT NULL DEFAULT 'operator',
  acked_at TEXT NOT NULL,
  PRIMARY KEY (scene_id, alarm_key),
  FOREIGN KEY (scene_id) REFERENCES design_scenes(id) ON DELETE CASCADE
);
