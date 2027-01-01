// LAN Sync Module — Peer Transport Port Contract (Interface Specification)

export const REQUIRED_PEER_CLIENT_METHODS = Object.freeze([
  'handshake',
  'pushOps',
  'pullOps',
  'fetchManifest',
  'fetchEntities',
]);

export function assertPeerClientPort(client) {
  if (!client || typeof client !== 'object') {
    throw new Error('LAN Sync PeerClientPort implementation is required.');
  }
  for (const method of REQUIRED_PEER_CLIENT_METHODS) {
    if (typeof client[method] !== 'function') {
      throw new Error(`LAN Sync PeerClientPort missing required method: ${method}`);
    }
  }
  return client;
}
