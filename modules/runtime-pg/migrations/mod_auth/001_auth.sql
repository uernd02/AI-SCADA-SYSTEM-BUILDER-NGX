-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_auth / 001_auth.sql
-- Scope: Exact 5 RBAC & Session Security tables from Enterprise ERD v2
-- =============================================================================

-- 1. auth_roles
CREATE TABLE IF NOT EXISTS auth_roles (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  role_name VARCHAR(80) NOT NULL,
  is_system_admin BOOLEAN NOT NULL DEFAULT false,
  description TEXT,
  created_at_ms BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_roles_name
  ON auth_roles (project_id, lower(role_name));

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_roles_one_admin
  ON auth_roles (project_id)
  WHERE is_system_admin = true;

-- 2. auth_role_permissions
-- References logical module_key string — NEVER optional module tables.
CREATE TABLE IF NOT EXISTS auth_role_permissions (
  role_id UUID NOT NULL REFERENCES auth_roles(id) ON DELETE CASCADE,
  module_key VARCHAR(60) NOT NULL,
  permission_code VARCHAR(40) NOT NULL,
  PRIMARY KEY (role_id, module_key, permission_code)
);

-- 3. auth_users
CREATE TABLE IF NOT EXISTS auth_users (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  username VARCHAR(80) NOT NULL,
  password_hash TEXT NOT NULL,
  role_id UUID NOT NULL REFERENCES auth_roles(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_login_at_ms BIGINT,
  created_at_ms BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_users_username
  ON auth_users (project_id, lower(username));

-- 4. auth_user_resource_scopes
CREATE TABLE IF NOT EXISTS auth_user_resource_scopes (
  user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  resource_type VARCHAR(24) NOT NULL CHECK (resource_type IN ('module', 'asset_node', 'device')),
  resource_id VARCHAR(64) NOT NULL,
  allowed BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, resource_type, resource_id)
);

-- 5. auth_sessions
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash VARCHAR(128) PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  client_ip VARCHAR(64),
  expires_at_ms BIGINT NOT NULL,
  revoked_at_ms BIGINT
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_project_user
  ON auth_sessions (project_id, user_id);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
  ON auth_sessions (expires_at_ms);
