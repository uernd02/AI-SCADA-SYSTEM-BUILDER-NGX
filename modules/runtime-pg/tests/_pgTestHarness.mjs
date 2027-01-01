// Ephemeral local PostgreSQL 16 test database harness for runtime-pg verification suites.
// Reads PGHOST/DB_HOST, PGPORT/DB_PORT, PGUSER/DB_USER, PGPASSWORD/DB_PASSWORD from env.

import pg from 'pg';
import { createPgPool } from '../infrastructure/pgPool.mjs';

const { Client } = pg;

export function getAdminPgConfig() {
  return {
    host: process.env.PGHOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.PGPORT || process.env.DB_PORT || 5432),
    user: process.env.PGUSER || process.env.DB_USER || 'postgres',
    password: process.env.PGPASSWORD ?? process.env.DB_PASSWORD ?? '12345',
    database: process.env.PG_ADMIN_DATABASE || 'postgres',
  };
}

/**
 * Create an ephemeral isolated PostgreSQL 16 database, run fn(db, dbName), and drop it on exit.
 *
 * @template T
 * @param {string} prefix
 * @param {(ctx: { db: any, dbName: string }) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withEphemeralPgDb(prefix, fn) {
  const safePrefix = String(prefix || 'test').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 24);
  const dbName = `ngx_rt_${safePrefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const adminCfg = getAdminPgConfig();

  const admin = new Client(adminCfg);
  await admin.connect();
  let created = false;
  let db = null;

  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
    created = true;
    db = createPgPool({
      host: adminCfg.host,
      port: adminCfg.port,
      user: adminCfg.user,
      password: adminCfg.password,
      database: dbName,
    });
    return await fn({ db, dbName });
  } finally {
    if (db) {
      await db.close().catch(() => {});
    }
    if (created) {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [dbName],
      ).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {});
    }
    await admin.end().catch(() => {});
  }
}
