import {opcuaNodeIdIssues} from './opcUaNodeId.mjs';

import {nativeOpcUa,nativeOpcUaId,isOpcUaProtocol} from './nativeOpcUa.mjs';

export function getDriverDefinition(id,version){
  if(id===nativeOpcUaId && version===nativeOpcUa.manifest.version)return nativeOpcUa;
  return getDriverPlugin(id,version);
}

// Contains only verified package records supplied by the builder catalog or runnable loader.
let installed = new Map();

export function setDriverPlugins(records) {
  const next = new Map();
  for (const record of records) {
    const key = record.manifest.protocolId + '/' + record.manifest.version;
    if (next.has(key)) throw new Error('Duplicate installed driver ' + key);
    next.set(key, record);
  }
  installed = next;
}

export function listDriverPlugins() {
  return [...installed.values()];
}

export function getDriverPlugin(id, version) {
  return installed.get(id + '/' + version);
}

const transportFields = {
  ethercat: [],
  tcp: ['host', 'port'],
  serial: ['serialPath', 'baudRate', 'parity', 'dataBits', 'stopBits'],
};

export function validateFields(schema, raw, context) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid ' + context + ' settings.');
  const result = {};
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error('Unknown ' + context + ' field: ' + key);
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    let value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (value === undefined || value === '') value = spec.default;
    if (value === undefined) {
      if (schema.required?.includes(key)) throw new Error('Missing ' + context + ' field: ' + key);
      continue;
    }
    if (typeof value === 'string' && ['number', 'integer'].includes(spec.type) && value.trim()) value = Number(value);
    if (spec.type === 'boolean' && ['true', 'false'].includes(value)) value = value === 'true';
    const label = context + ' field ' + key;
    if (spec.type === 'number' || spec.type === 'integer') {
      if (!Number.isFinite(value) || (spec.type === 'integer' && !Number.isSafeInteger(value))) throw new Error('Invalid ' + label);
      if (value < spec.minimum || value > spec.maximum) throw new Error('Out of range: ' + label);
    } else if (typeof value !== spec.type) throw new Error('Invalid ' + label);
    if (typeof value === 'string' && (value.length > (spec.maxLength ?? 4096) || value.length < (spec.minLength ?? 0))) {
      throw new Error('Invalid length: ' + label);
    }
    if (spec.enum && !spec.enum.includes(value)) throw new Error('Unsupported value for ' + label);
    result[key] = value;
  }
  return result;
}

export function pluginConnection(manifest, raw) {
  const fields = manifest.protocolId==='modbus-ascii' ? [...transportFields.serial,'unitId'] : transportFields[manifest.transport];
  const provided = raw.driverConfig ?? {};
  if (!provided || typeof provided !== 'object' || Array.isArray(provided)) throw new Error('Invalid driver connection settings.');
  const values = {...provided};
  for (const key of fields) {
    if (Object.hasOwn(provided, key)) throw new Error('Set ' + key + ' on the device connection.');
    if (Object.hasOwn(manifest.connectionSchema.properties, key) && raw[key] !== undefined) values[key] = raw[key];
  }
  const driverConfig = validateFields(manifest.connectionSchema, values, 'connection');
  const connection = {};
  for (const key of fields) {
    if (Object.hasOwn(driverConfig, key)) {
      connection[key] = driverConfig[key];
      delete driverConfig[key];
    }
  }
  return {driverConfig, connection};
}

export function pluginMapping(manifest, raw) {
  const fields = validateFields(manifest.mappingSchema, raw.driverFields ?? {}, 'mapping');
  if (isOpcUaProtocol(manifest.protocolId)) {
    const [issue] = opcuaNodeIdIssues(fields.nodeId);
    if (issue) throw new Error(issue);
  }
  return fields;
}
