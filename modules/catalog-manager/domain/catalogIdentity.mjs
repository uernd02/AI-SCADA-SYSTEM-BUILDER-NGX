// Pure device identity & protocol normalization functions for Catalog Manager.
// STRICTLY PURE: zero Node built-in, database, filesystem, or HTTP imports.

import {
  CATALOG_LIMITS,
  DEFAULT_PHYSICAL_INTERFACE,
  PROTOCOL_INTERFACE_DEFAULTS,
} from './contracts.mjs';
import { CatalogValidationError } from './errors.mjs';

/**
 * Convert arbitrary human-readable text to a normalized uppercase catalog code.
 *
 * @param {unknown} text
 * @param {string} [fallback='CUSTOM']
 * @returns {string}
 */
export function toCode(text, fallback = 'CUSTOM') {
  const raw = String(text ?? '').trim().toUpperCase();
  if (!raw) return fallback;
  const cleaned = raw
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, CATALOG_LIMITS.MAX_CODE_LEN)
    .replace(/_+$/g, '');
  return cleaned || fallback;
}

/**
 * Resolve a canonical protocol code from a protocol name, adapter id, or code.
 *
 * @param {unknown} protocolNameOrCode
 * @returns {string}
 */
export function inferProtocolCode(protocolNameOrCode) {
  const raw = String(protocolNameOrCode ?? '').trim();
  if (!raw) return 'CUSTOM';

  const compact = raw.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

  if (PROTOCOL_INTERFACE_DEFAULTS[compact]) return compact;

  if (compact.includes('MODBUS')) {
    if (compact.includes('ASCII')) return 'MODBUS_ASCII';
    if (compact.includes('TCP') || compact.includes('IP')) return 'MODBUS_TCP';
    if (compact.includes('RTU') || compact.includes('RS485') || compact.includes('RS_485') || compact.includes('SERIAL')) {
      return 'MODBUS_RTU';
    }
    return 'MODBUS_TCP';
  }
  if (compact === 'S7' || compact.includes('SIEMENS_S7') || compact.startsWith('S7_')) return 'SIEMENS_S7';
  if (compact.includes('OPC_UA') || compact.includes('OPCUA')) {
    return compact.includes('NATIVE') ? 'OPC_UA_NATIVE' : 'OPC_UA';
  }
  if (compact.includes('BACNET')) {
    return compact.includes('IP') && !compact.includes('MSTP') ? 'BACNET_IP' : 'BACNET_MSTP';
  }
  if (compact.includes('DNP3')) {
    if (compact.includes('SERIAL') || compact.includes('RS485') || compact.includes('RS_485') || compact.includes('RTU')) {
      return 'DNP3_SERIAL';
    }
    return 'DNP3_TCP';
  }
  if (compact === 'EIP' || compact.includes('ETHERNET_IP') || compact.includes('ETHERNETIP') || compact.includes('CIP_PCCC')) {
    return 'ETHERNET_IP';
  }
  if (compact.includes('SLMP') || compact.includes('MC_PROTOCOL')) return 'SLMP_TCP';
  if (compact.includes('ETHERCAT')) return 'ETHERCAT';
  if (compact.includes('MQTT')) return 'MQTT';
  if (compact.includes('TCP_JSON')) return 'TCP_JSON';
  if (compact.includes('RAW_TCP')) return 'RAW_TCP';
  if (compact.includes('PROFINET')) return 'PROFINET';
  if (compact.includes('MP_BUS') || compact.includes('MPBUS')) return 'MP_BUS';

  return toCode(raw, 'CUSTOM');
}

/**
 * Derive a protocol family identifier from a protocol name or code.
 *
 * @param {unknown} protocolNameOrCode
 * @returns {string}
 */
export function inferProtocolFamily(protocolNameOrCode) {
  const code = inferProtocolCode(protocolNameOrCode);
  if (code.startsWith('MODBUS')) return 'MODBUS';
  if (code === 'SIEMENS_S7' || code.startsWith('S7')) return 'SIEMENS_S7';
  if (code.startsWith('OPC_UA') || code.includes('OPCUA')) return 'OPC_UA';
  if (code.startsWith('BACNET')) return 'BACNET';
  if (code.startsWith('DNP3')) return 'DNP3';
  if (code === 'ETHERNET_IP' || code.includes('ETHERNET_IP')) return 'ETHERNET_IP';
  if (code.startsWith('SLMP')) return 'SLMP';
  if (code === 'ETHERCAT') return 'ETHERCAT';
  if (code.startsWith('MQTT')) return 'MQTT';
  if (code === 'RAW_TCP' || code === 'TCP_JSON') return 'RAW_TCP';
  return 'CUSTOM';
}

/**
 * Infer default physical interface `{ code, name }` from a protocol code or name.
 *
 * @param {unknown} protocolCode
 * @returns {{ code: string, name: string }}
 */
export function inferDefaultInterface(protocolCode) {
  const normalized = inferProtocolCode(protocolCode);
  const matched = PROTOCOL_INTERFACE_DEFAULTS[normalized];
  if (matched) {
    return { code: matched.code, name: matched.name };
  }
  const upper = String(protocolCode ?? '').trim().toUpperCase();
  if (upper.includes('RS485') || upper.includes('RS-485') || upper.includes('SERIAL') || upper.includes('MSTP')) {
    return { code: 'RS485', name: 'RS-485' };
  }
  if (upper.includes('ETHERCAT')) {
    return { code: 'ETHERCAT', name: 'EtherCAT' };
  }
  return { code: DEFAULT_PHYSICAL_INTERFACE.code, name: DEFAULT_PHYSICAL_INTERFACE.name };
}

function normalizeInterfaceCode(name) {
  const compact = String(name ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
  if (compact === 'RS485') return 'RS485';
  if (compact === 'RS232') return 'RS232';
  if (compact === 'RS422') return 'RS422';
  if (compact === 'ETHERNET' || compact === 'RJ45' || compact === 'TCPIP') return 'ETHERNET';
  if (compact === 'ETHERCAT') return 'ETHERCAT';
  if (compact === 'MPBUS') return 'MP_BUS';
  return toCode(name, 'ETHERNET');
}

function requireTextField(value, fieldLabel, maxLen = CATALOG_LIMITS.MAX_NAME_LEN) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new CatalogValidationError(`${fieldLabel} is required.`, {
      code: 'MISSING_REQUIRED_FIELD',
      details: { field: fieldLabel },
    });
  }
  const trimmed = String(value).trim();
  if (!trimmed) {
    throw new CatalogValidationError(`${fieldLabel} is required.`, {
      code: 'MISSING_REQUIRED_FIELD',
      details: { field: fieldLabel },
    });
  }
  if (trimmed.length > maxLen) {
    throw new CatalogValidationError(`${fieldLabel} exceeds maximum length of ${maxLen} characters.`, {
      code: 'FIELD_TOO_LONG',
      details: { field: fieldLabel, maxLen },
    });
  }
  return trimmed;
}

function optionalTextField(value, fieldLabel, maxLen = 1000) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new CatalogValidationError(`${fieldLabel} exceeds maximum length of ${maxLen} characters.`, {
      code: 'FIELD_TOO_LONG',
      details: { field: fieldLabel, maxLen },
    });
  }
  return trimmed;
}

/**
 * Validate and normalize minimal user device identity input into complete catalog codes & metadata.
 * Requires ONLY `deviceType`, `brand`, `model`, and `protocol`.
 *
 * @param {Record<string, unknown>} input
 */
export function normalizeDeviceIdentity(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CatalogValidationError('Device identity payload must be a JSON object.');
  }

  const deviceType = requireTextField(input.deviceType, 'Device type');
  const brand = requireTextField(input.brand, 'Brand');
  const model = requireTextField(input.model, 'Model');
  const protocol = requireTextField(input.protocol, 'Protocol');

  const typeCode = toCode(input.typeCode || deviceType, 'CUSTOM_TYPE');
  const brandCode = toCode(input.brandCode || brand, 'CUSTOM_BRAND');
  const modelCode = toCode(input.modelCode || model, 'CUSTOM_MODEL');
  const protocolCode = input.protocolCode
    ? toCode(input.protocolCode, 'CUSTOM')
    : inferProtocolCode(protocol);
  const protocolFamily = inferProtocolFamily(protocolCode || protocol);

  const explicitInterfaceName = optionalTextField(input.interfaceName, 'Interface name', CATALOG_LIMITS.MAX_NAME_LEN);
  const defaultIface = inferDefaultInterface(protocolCode);
  const interfaceName = explicitInterfaceName || defaultIface.name;
  const interfaceCode = input.interfaceCode
    ? toCode(input.interfaceCode, defaultIface.code)
    : explicitInterfaceName
      ? normalizeInterfaceCode(explicitInterfaceName)
      : defaultIface.code;

  const series = optionalTextField(input.series, 'Series', CATALOG_LIMITS.MAX_NAME_LEN);
  const notes = optionalTextField(input.notes, 'Notes', 2000);
  const description = optionalTextField(input.description, 'Description', 2000);

  const explicitProfileName = optionalTextField(input.profileName, 'Profile name', CATALOG_LIMITS.MAX_NAME_LEN);
  const profileName = explicitProfileName || `${brand} ${model} Register Profile`.slice(0, CATALOG_LIMITS.MAX_NAME_LEN);

  let profileCode = 'USER_CSV';
  if (typeof input.profileCode === 'string' && input.profileCode.trim()) {
    profileCode = toCode(input.profileCode, 'USER_CSV');
  }

  return {
    deviceType,
    typeCode,
    brand,
    brandCode,
    model,
    modelCode,
    series,
    description,
    protocol,
    protocolCode,
    protocolFamily,
    interfaceName,
    interfaceCode,
    profileCode,
    profileName,
    notes,
  };
}
