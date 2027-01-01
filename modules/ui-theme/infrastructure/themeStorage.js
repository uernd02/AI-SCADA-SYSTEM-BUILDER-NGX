/**
 * UI Theme Infrastructure Layer — Persistence & Cross-Tab Broadcast Adapter
 *
 * Encapsulates localStorage read/write and BroadcastChannel synchronization
 * with defensive error handling for restricted browser contexts and Node.js.
 *
 * Architecture invariant:
 *   - Imports from domain/ ONLY (zero external module imports)
 *   - Runs safely in modern browsers and Node.js
 */

const REMOTE_CHANGE_EVENT_TYPE = 'UI_SKIN_CHANGE';

/**
 * Safely resolves the default localStorage instance without throwing in
 * restricted browser contexts or headless runtimes.
 *
 * @returns {Storage | null}
 */
function resolveDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage access (e.g., sandboxed iframe or blocked cookies)
  }
  return null;
}

/**
 * Safely resolves the default BroadcastChannel constructor when available.
 *
 * @returns {typeof BroadcastChannel | null}
 */
function resolveDefaultBroadcastChannel() {
  try {
    if (typeof globalThis !== 'undefined' && typeof globalThis.BroadcastChannel === 'function') {
      return globalThis.BroadcastChannel;
    }
  } catch {
    // BroadcastChannel unavailable or blocked
  }
  return null;
}

/**
 * Generates a unique sender identifier for loop-free cross-tab messaging.
 *
 * @returns {string}
 */
function createSenderId() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall through to deterministic-free fallback
  }
  return `ui-theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Creates a storage and cross-tab broadcast adapter for UI theme persistence.
 *
 * @param {object} [options]
 * @param {string} [options.storageKey='merge_ui_skin_v1']
 * @param {string} [options.channelName='merge-ui-theme-v1']
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} [options.storage]
 * @param {typeof BroadcastChannel | null} [options.BroadcastChannelCtor]
 */
export function createThemeStorage({
  storageKey = 'merge_ui_skin_v1',
  channelName = 'merge-ui-theme-v1',
  storage = resolveDefaultStorage(),
  BroadcastChannelCtor = resolveDefaultBroadcastChannel(),
} = {}) {
  const sender = createSenderId();
  const remoteListeners = new Set();

  /** @type {BroadcastChannel | null} */
  let channel = null;
  let channelBound = false;
  let destroyed = false;

  /**
   * Handles incoming BroadcastChannel messages and dispatches valid remote
   * skin changes while ignoring messages sent by this instance.
   *
   * @param {MessageEvent | { data?: unknown }} event
   */
  function handleChannelMessage(event) {
    if (destroyed) {
      return;
    }

    const payload =
      event && typeof event === 'object' && 'data' in event ? event.data : event;

    if (!payload || typeof payload !== 'object') {
      return;
    }

    if (payload.type !== REMOTE_CHANGE_EVENT_TYPE) {
      return;
    }

    if (payload.sender === sender) {
      return;
    }

    if (typeof payload.themeId !== 'string' || payload.themeId.trim().length === 0) {
      return;
    }

    for (const listener of [...remoteListeners]) {
      try {
        listener(payload.themeId);
      } catch {
        // Isolate subscriber failures so other listeners continue receiving updates
      }
    }
  }

  /**
   * Lazily opens and binds the BroadcastChannel if a constructor is available.
   *
   * @returns {BroadcastChannel | null}
   */
  function ensureChannel() {
    if (destroyed) {
      return null;
    }
    if (channel) {
      return channel;
    }
    if (typeof BroadcastChannelCtor !== 'function') {
      return null;
    }
    try {
      const instance = new BroadcastChannelCtor(channelName);
      channel = instance;
      bindChannel(instance);
      return channel;
    } catch {
      channel = null;
      return null;
    }
  }

  /**
   * Attaches the message listener to a BroadcastChannel instance once.
   *
   * @param {BroadcastChannel} instance
   */
  function bindChannel(instance) {
    if (channelBound || !instance) {
      return;
    }
    try {
      if (typeof instance.addEventListener === 'function') {
        instance.addEventListener('message', handleChannelMessage);
        channelBound = true;
      } else {
        instance.onmessage = handleChannelMessage;
        channelBound = true;
      }
    } catch {
      // Ignore listener attachment errors in restricted environments
    }
  }

  /**
   * Reads the persisted theme ID from storage.
   *
   * @returns {string | null}
   */
  function read() {
    if (!storage || typeof storage.getItem !== 'function') {
      return null;
    }
    try {
      const value = storage.getItem(storageKey);
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * Persists the theme ID to storage.
   *
   * @param {string} themeId
   * @returns {boolean}
   */
  function write(themeId) {
    if (!storage || typeof storage.setItem !== 'function') {
      return false;
    }
    if (typeof themeId !== 'string' || themeId.trim().length === 0) {
      return false;
    }
    try {
      storage.setItem(storageKey, themeId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Broadcasts a theme change message to other open tabs via BroadcastChannel.
   *
   * @param {string} themeId
   * @returns {boolean}
   */
  function broadcast(themeId) {
    if (destroyed || typeof themeId !== 'string' || themeId.trim().length === 0) {
      return false;
    }
    const activeChannel = ensureChannel();
    if (!activeChannel || typeof activeChannel.postMessage !== 'function') {
      return false;
    }
    try {
      activeChannel.postMessage({
        type: REMOTE_CHANGE_EVENT_TYPE,
        themeId,
        sender,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Subscribes to remote BroadcastChannel skin changes (ignoring own sender).
   *
   * @param {(themeId: string) => void} callback
   * @returns {() => void} Unsubscribe function
   */
  function onRemoteChange(callback) {
    if (destroyed || typeof callback !== 'function') {
      return () => {};
    }
    ensureChannel();
    remoteListeners.add(callback);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      remoteListeners.delete(callback);
    };
  }

  /**
   * Safely unsubscribes listeners and closes the underlying BroadcastChannel.
   */
  function destroy() {
    if (destroyed) {
      return;
    }
    destroyed = true;
    remoteListeners.clear();

    if (channel) {
      try {
        if (typeof channel.removeEventListener === 'function') {
          channel.removeEventListener('message', handleChannelMessage);
        }
        if ('onmessage' in channel && channel.onmessage === handleChannelMessage) {
          channel.onmessage = null;
        }
        if (typeof channel.close === 'function') {
          channel.close();
        }
      } catch {
        // Ignore teardown errors
      }
      channel = null;
      channelBound = false;
    }
  }

  return Object.freeze({
    read,
    write,
    broadcast,
    onRemoteChange,
    destroy,
  });
}
