-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_integrations / 001_integrations.sql
-- Scope: Exact 3 External API Keys & Outbound Webhook Delivery tables
-- Note: Zero hard FKs to other optional modules (only Core Kernel core_projects
--       and intra-module webhook_endpoints).
-- =============================================================================

-- 1. api_keys
CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  key_prefix VARCHAR(16) NOT NULL,
  key_hash VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  expires_at_ms BIGINT,
  last_used_at_ms BIGINT
);

CREATE INDEX IF NOT EXISTS idx_api_keys_project_active
  ON api_keys (project_id, is_active);

-- 2. webhook_endpoints
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES core_projects(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  target_url VARCHAR(300) NOT NULL,
  encrypted_hmac_secret TEXT NOT NULL,
  encryption_key_version INTEGER NOT NULL DEFAULT 1 CHECK (encryption_key_version > 0),
  encryption_alg VARCHAR(32) NOT NULL DEFAULT 'aes-256-gcm',
  subscribed_events_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  timeout_ms INTEGER NOT NULL DEFAULT 5000 CHECK (timeout_ms > 0),
  max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries >= 0)
);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_project_active
  ON webhook_endpoints (project_id, is_active);

-- 3. webhook_deliveries
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  endpoint_id UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_type VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  payload_json JSONB NOT NULL,
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  http_status SMALLINT,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'DEAD_LETTER')),
  next_retry_ms BIGINT,
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_next_retry
  ON webhook_deliveries (status, next_retry_ms);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint_created
  ON webhook_deliveries (endpoint_id, created_at_ms DESC);
