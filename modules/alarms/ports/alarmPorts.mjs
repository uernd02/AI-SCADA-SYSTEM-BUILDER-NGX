// Ports & Contracts for Alarms clean-layer repositories.
// Strictly pure: zero Node/DB/HTTP imports.

export const ALARM_PORT_CONTRACTS = Object.freeze({
  taxonomyRepo: Object.freeze([
    'listCustomClasses',
    'getCustomClassById',
    'createCustomClass',
    'deleteCustomClass',
    'countRulesUsingClass',
    'getRuleMeta',
    'getRuleMetaMap',
    'upsertRuleMeta',
    'deleteRuleMeta',
    'getEventMetaMap',
    'insertEventMeta',
  ]),
  reportTemplateRepo: Object.freeze([
    'listTemplates',
    'getTemplateById',
    'saveTemplate',
    'deleteTemplate',
  ]),
});

/**
 * Assert that an adapter implements all required methods of a port contract.
 *
 * @param {'taxonomyRepo' | 'reportTemplateRepo'} portName
 * @param {Record<string, any>} adapter
 */
export function assertAlarmPortContract(portName, adapter) {
  const required = ALARM_PORT_CONTRACTS[portName];
  if (!required) {
    throw new Error(`Unknown alarm port contract "${portName}".`);
  }
  if (!adapter || typeof adapter !== 'object') {
    throw new Error(`Alarm port "${portName}" requires an adapter object.`);
  }
  for (const method of required) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`Alarm port "${portName}" adapter is missing required method "${method}()".`);
    }
  }
  return adapter;
}
