-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_redundancy / 001_redundancy.sql
-- Scope: Exact 2 High-Availability Cluster Nodes & Distributed Fencing Lease tables
-- Note: Zero hard FKs to other optional modules (only Core Kernel core_projects
--       and intra-module cluster_nodes).
-- =============================================================================

-- 1. cluster_nodes
CREATE TABLE IF NOT EXISTS cluster_nodes (
  node_id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  hostname VARCHAR(160) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('PRIMARY', 'STANDBY', 'WITNESS')),
  state VARCHAR(20) NOT NULL DEFAULT 'ONLINE' CHECK (state IN ('ONLINE', 'DEGRADED', 'OFFLINE')),
  last_heartbeat_ms BIGINT NOT NULL,
  app_version VARCHAR(40) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cluster_nodes_project_heartbeat
  ON cluster_nodes (project_id, last_heartbeat_ms DESC);

-- 2. cluster_leases
CREATE TABLE IF NOT EXISTS cluster_leases (
  lease_name VARCHAR(60) PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  holder_node_id UUID NOT NULL REFERENCES cluster_nodes(node_id) ON DELETE CASCADE,
  fencing_token BIGINT NOT NULL DEFAULT 1 CHECK (fencing_token > 0),
  lease_expires_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cluster_leases_project_expires
  ON cluster_leases (project_id, lease_expires_ms);
