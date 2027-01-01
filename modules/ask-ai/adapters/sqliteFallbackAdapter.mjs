// Backwards-compatible re-export wrapper for the dedicated Ask AI SQLite DataPort adapter.
// New callers should import `createSqliteDataAdapter` from `./sqliteDataAdapter.mjs`.

export {
  createSqliteDataAdapter,
  createSqliteDataAdapter as createSqliteFallbackAdapter,
} from './sqliteDataAdapter.mjs';
