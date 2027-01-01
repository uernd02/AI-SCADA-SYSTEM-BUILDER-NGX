// Explicit DataPort contract & runtime validator for Ask AI.
// STRICTLY PURE: zero DB, HTTP, or adapter imports.

export const DATA_PORT_METHODS = Object.freeze([
  'getMode',
  'getProjectMeta',
  'getEntitledScope',
  'getProviderSettings',
  'saveProviderSettings',
  'recordTestResult',
  'countOtherProjectSettings',
  'listTagKnowledge',
  'upsertTagKnowledge',
  'searchProjectCatalog',
  'listAssets',
  'queryLatestValues',
  'queryHistorySummary',
  'queryAlarmsSummary',
  'queryDevicesInventory',
  'createConversation',
  'getConversation',
  'listConversations',
  'appendMessage',
  'listMessages',
  'cleanRuntimeData',
]);

/**
 * Runtime contract validator ensuring an injected DataPort adapter implements every required method.
 *
 * @param {any} port
 */
export function assertDataPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Ask AI requires a valid DataPort implementation object.');
  }
  const missing = DATA_PORT_METHODS.filter((method) => typeof port[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`DataPort implementation is missing required method(s): ${missing.join(', ')}`);
  }
  return port;
}
