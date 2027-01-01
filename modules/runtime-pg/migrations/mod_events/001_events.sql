-- =============================================================================
-- MERGE AI SCADA SYSTEM BUILDER — Enterprise Database (PostgreSQL 16 + TimescaleDB)
-- Migration: mod_events / 001_events.sql
-- Scope: Tamper-evident hash-chained audit & event log module (1 logical table).
--
-- Note:
--   The sole logical table `event_log` is provisioned in `postMigrate.mjs` via
--   `timescaleAdapter.createTimeSeriesTable(...)` so it seamlessly uses a
--   TimescaleDB hypertable when available or native PostgreSQL 16 declarative
--   `PARTITION BY RANGE (ts_ms)` otherwise.
--   Zero hard FK to `auth_users` so kiosk / no-auth runtimes remain independent.
-- =============================================================================

SELECT 1;
