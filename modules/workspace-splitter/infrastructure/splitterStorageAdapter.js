/**
 * ============================================================================
 * MODULE: workspace-splitter / infrastructure / splitterStorageAdapter.js
 * LAYER:  Infrastructure Layer (Storage Persistence Adapter)
 * ============================================================================
 *
 * ARCHITECTURAL CONTRACT:
 *   - ZERO domain logic, ZERO DOM manipulation.
 *   - Wraps Web Storage (or any compatible storage implementation) in defensive
 *     try/catch blocks so private browsing, quota exhaustion, sandboxed iframes,
 *     SSR, and Node test runs never throw.
 */

function resolveDefaultStorage() {
  try {
    return globalThis?.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Creates a defensive numeric storage adapter bound to a single storage key.
 *
 * @param {string} storageKey
 * @param {Storage|null} [storageImpl]
 * @returns {{ readNumber: () => number|null, writeNumber: (val: number) => boolean, clear: () => boolean }}
 */
export function createSplitterStorageAdapter(storageKey, storageImpl = undefined) {
  const key = typeof storageKey === 'string' && storageKey.trim().length > 0
    ? storageKey.trim()
    : '';

  const getStore = () => (storageImpl !== undefined ? storageImpl : resolveDefaultStorage());

  function readNumber() {
    if (!key) return null;
    try {
      const store = getStore();
      if (!store || typeof store.getItem !== 'function') return null;
      const raw = store.getItem(key);
      if (raw === null || raw === undefined || raw === '') return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeNumber(val) {
    if (!key || typeof val !== 'number' || !Number.isFinite(val)) return false;
    try {
      const store = getStore();
      if (!store || typeof store.setItem !== 'function') return false;
      store.setItem(key, String(val));
      return true;
    } catch {
      return false;
    }
  }

  function clear() {
    if (!key) return false;
    try {
      const store = getStore();
      if (!store || typeof store.removeItem !== 'function') return false;
      store.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  return {
    readNumber,
    writeNumber,
    clear,
  };
}
