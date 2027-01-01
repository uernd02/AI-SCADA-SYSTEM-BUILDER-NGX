// Explicit port contracts for the Recipes module (Hexagonal / Clean Layer Architecture).
// Defines required methods for external host dependencies; ZERO implementation imports.

export const PORT_CONTRACTS = Object.freeze({
  tagGateway: Object.freeze(['getLiveSnapshot', 'getProjectComm', 'writeTag']),
  alarmCheck: Object.freeze(['getCriticalAlarmCount']),
  entitlement: Object.freeze(['isEnforced', 'isTagEnabled', 'filterTags']),
  redundancy: Object.freeze(['assertWriteAllowed']),
  audit: Object.freeze(['emit']),
  handshakeRepo: Object.freeze(['getConfig', 'upsertConfig']),
  internalTagRepo: Object.freeze(['listByProject', 'getByName', 'getById', 'create', 'update', 'writeValue', 'remove']),
  recipeMetaRepo: Object.freeze(['getNumbersForScope', 'ensureNumber', 'setNumber', 'removeEntity']),
});

/**
 * Runtime guard ensuring an adapter satisfies its required port contract.
 *
 * @param {string} name
 * @param {Record<string, any> | null | undefined} impl
 * @param {readonly string[]} requiredMethods
 */
export function assertPortContract(name, impl, requiredMethods) {
  if (!impl || typeof impl !== 'object') {
    throw new Error(`Recipes port "${name}" must be a non-null object.`);
  }
  const missing = [];
  for (let i = 0; i < requiredMethods.length; i++) {
    const methodName = requiredMethods[i];
    if (typeof impl[methodName] !== 'function') {
      missing.push(methodName);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Recipes port "${name}" is missing required method(s): ${missing.join(', ')}.`);
  }
  return impl;
}
