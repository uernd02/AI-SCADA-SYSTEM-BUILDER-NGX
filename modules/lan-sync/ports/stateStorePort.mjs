// LAN Sync Module — State Store Port Contract (Interface Specification)
// Concrete implementation lives in infrastructure/syncStateDb.mjs.

export const REQUIRED_STATE_STORE_METHODS = Object.freeze([
  'getConfig',
  'saveConfig',
  'listPeers',
  'getPeer',
  'upsertPeer',
  'removePeer',
  'updatePeerStatus',
  'updatePeerCursor',
  'getEntityState',
  'listEntityStatesByScope',
  'upsertEntityState',
  'isScopeBaselineDone',
  'markScopeBaselineDone',
  'hasOpId',
  'recordOp',
  'getOpsSince',
  'getLatestSeq',
  'appendAudit',
  'listAudit',
  'close',
]);

export function assertStateStorePort(store) {
  if (!store || typeof store !== 'object') {
    throw new Error('LAN Sync StateStorePort implementation is required.');
  }
  for (const method of REQUIRED_STATE_STORE_METHODS) {
    if (typeof store[method] !== 'function') {
      throw new Error(`LAN Sync StateStorePort missing required method: ${method}`);
    }
  }
  return store;
}
