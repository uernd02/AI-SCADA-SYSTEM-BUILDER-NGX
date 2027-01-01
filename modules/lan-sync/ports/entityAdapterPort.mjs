// LAN Sync Module — Entity Adapter Port Contract (Interface Specification)
// Each synced domain (catalog, protocols, projects, designs, components, features)
// implements this port cleanly in infrastructure/adapters/*.mjs.

export const REQUIRED_ENTITY_ADAPTER_METHODS = Object.freeze([
  'getScope',
  'hasLocalChangesSinceLastScan',
  'listEntityDigests',
  'exportEntity',
  'applyUpsert',
  'applyDelete',
]);

export function assertEntityAdapterPort(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new Error('LAN Sync EntityAdapterPort implementation is required.');
  }
  for (const method of REQUIRED_ENTITY_ADAPTER_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`LAN Sync EntityAdapterPort missing required method: ${method}`);
    }
  }
  return adapter;
}
