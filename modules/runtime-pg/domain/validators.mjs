/**
 * Pure domain validation functions and structured ValidationError
 * for the MERGE AI SCADA SYSTEM BUILDER Enterprise Runtime Database.
 *
 * Pure JS — zero external dependencies.
 */

import {
  ACCESS_MODES,
  ALARM_LIMIT_TYPES,
  ALARM_PRIORITIES,
  ASSET_NODE_TYPES,
  CUSTOM_FIELD_ENTITY_TYPES,
  CUSTOM_FIELD_VALUE_TYPES,
  INTERVAL_MS_MAX,
  INTERVAL_MS_MIN,
  MODULE_KEYS,
  SAMPLE_STRATEGIES,
  STORAGE_MODES,
  SUPPRESSION_STATES,
  TAG_DATA_TYPES,
  TRANSPORT_KINDS,
} from './constants.mjs';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{0,62}$/;
const PROTOCOL_CODE_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/;
const BROKER_URL_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/.+/;
const SERIAL_DATA_BITS = Object.freeze([5, 6, 7, 8]);
const SERIAL_STOP_BITS = Object.freeze([1, 1.5, 2]);
const SERIAL_PARITIES = Object.freeze(['none', 'even', 'odd', 'mark', 'space']);

const MODULE_KEY_SET = new Set(MODULE_KEYS);
const ASSET_NODE_TYPE_SET = new Set(ASSET_NODE_TYPES);
const TRANSPORT_KIND_SET = new Set(TRANSPORT_KINDS);
const ACCESS_MODE_SET = new Set(ACCESS_MODES);
const STORAGE_MODE_SET = new Set(STORAGE_MODES);
const SAMPLE_STRATEGY_SET = new Set(SAMPLE_STRATEGIES);
const ALARM_LIMIT_TYPE_SET = new Set(ALARM_LIMIT_TYPES);
const ALARM_PRIORITY_SET = new Set(ALARM_PRIORITIES);
const SUPPRESSION_STATE_SET = new Set(SUPPRESSION_STATES);
const TAG_DATA_TYPE_SET = new Set(TAG_DATA_TYPES);
const CUSTOM_FIELD_ENTITY_TYPE_SET = new Set(CUSTOM_FIELD_ENTITY_TYPES);
const CUSTOM_FIELD_VALUE_TYPE_SET = new Set(CUSTOM_FIELD_VALUE_TYPES);

/**
 * Structured domain validation error with HTTP-compatible status (400) and error code.
 */
export class ValidationError extends Error {
  /**
   * @param {string} message
   * @param {string | { code?: string, field?: string | null, details?: unknown, status?: number }} [codeOrOptions]
   * @param {string | null} [field]
   */
  constructor(message, codeOrOptions = {}, field = null) {
    super(message);
    this.name = 'ValidationError';

    if (typeof codeOrOptions === 'string') {
      this.code = codeOrOptions;
      this.field = field;
      this.details = null;
      this.status = 400;
    } else {
      const opts = codeOrOptions && typeof codeOrOptions === 'object' ? codeOrOptions : {};
      this.code = opts.code ?? 'VALIDATION_ERROR';
      this.field = opts.field ?? field ?? null;
      this.details = opts.details ?? null;
      this.status = typeof opts.status === 'number' ? opts.status : 400;
    }
  }
}

function assertObject(value, field = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`${field} must be a non-null object`, {
      code: 'INVALID_OBJECT',
      field,
    });
  }
  return value;
}

function assertFiniteNumber(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`${field} must be a finite number`, {
      code: 'INVALID_NUMBER',
      field,
    });
  }
  return value;
}

function assertInteger(value, field) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ValidationError(`${field} must be an integer`, {
      code: 'INVALID_INTEGER',
      field,
    });
  }
  return value;
}

function assertEnumValue(value, allowedSet, allowedList, field, code) {
  if (typeof value !== 'string' || !allowedSet.has(value)) {
    throw new ValidationError(
      `${field} must be one of: ${allowedList.join(', ')}`,
      {
        code,
        field,
        details: { allowed: allowedList },
      }
    );
  }
  return value;
}

/**
 * Validates a canonical UUID string (including RFC 9562 UUIDv7 and UUIDv4).
 */
export function assertUuid(value, field = 'id') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new ValidationError(`${field} must be a valid UUID`, {
      code: 'INVALID_UUID',
      field,
    });
  }
  return value.toLowerCase();
}

/**
 * Validates a non-empty string with an optional maximum length.
 */
export function assertNonEmptyString(value, field = 'value', maxLen = 255) {
  if (typeof value !== 'string') {
    throw new ValidationError(`${field} must be a string`, {
      code: 'INVALID_STRING',
      field,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${field} must be a non-empty string`, {
      code: 'EMPTY_STRING',
      field,
    });
  }
  if (typeof maxLen === 'number' && Number.isFinite(maxLen) && trimmed.length > maxLen) {
    throw new ValidationError(`${field} must not exceed ${maxLen} characters`, {
      code: 'STRING_TOO_LONG',
      field,
      details: { maxLen, actualLen: trimmed.length },
    });
  }
  return trimmed;
}

/**
 * Validates a strict anti-SQL-injection allowlist identifier: `/^[a-z][a-z0-9_]{0,62}$/`.
 */
export function assertSafeIdentifier(value, field = 'identifier') {
  if (typeof value !== 'string' || !SAFE_IDENTIFIER_REGEX.test(value)) {
    throw new ValidationError(
      `${field} must match /^[a-z][a-z0-9_]{0,62}$/`,
      {
        code: 'INVALID_IDENTIFIER',
        field,
      }
    );
  }
  return value;
}

/**
 * Validates a registered runtime module key.
 */
export function assertModuleKey(key) {
  if (typeof key !== 'string' || !MODULE_KEY_SET.has(key)) {
    throw new ValidationError(
      `module_key must be one of: ${MODULE_KEYS.join(', ')}`,
      {
        code: 'INVALID_MODULE_KEY',
        field: 'module_key',
        details: { allowed: MODULE_KEYS },
      }
    );
  }
  return key;
}

/**
 * Validates an interval in milliseconds: integer between 100ms (0.1s) and 31622400000ms (366 days).
 * Never restricted to hardcoded bucket presets.
 */
export function assertIntervalMs(ms, field = 'interval_ms') {
  if (
    typeof ms !== 'number' ||
    !Number.isInteger(ms) ||
    ms < INTERVAL_MS_MIN ||
    ms > INTERVAL_MS_MAX
  ) {
    throw new ValidationError(
      `${field} must be an integer between ${INTERVAL_MS_MIN} and ${INTERVAL_MS_MAX}`,
      {
        code: 'INVALID_INTERVAL_MS',
        field,
        details: { min: INTERVAL_MS_MIN, max: INTERVAL_MS_MAX, value: ms },
      }
    );
  }
  return ms;
}

/**
 * Validates an ISA-95 asset hierarchy node input (`site`, `area`, `line`, `equipment`).
 */
export function validateAssetNodeInput(input) {
  assertObject(input, 'assetNode');

  const nodeType = assertEnumValue(
    input.node_type,
    ASSET_NODE_TYPE_SET,
    ASSET_NODE_TYPES,
    'node_type',
    'INVALID_ASSET_NODE_TYPE'
  );

  const rawName = input.display_name !== undefined ? input.display_name : input.name;
  const displayName = assertNonEmptyString(
    rawName,
    input.display_name !== undefined ? 'display_name' : 'name',
    200
  );

  let nodeKey = null;
  if (input.node_key !== undefined && input.node_key !== null) {
    nodeKey = assertSafeIdentifier(input.node_key, 'node_key');
  }

  let projectId = null;
  if (input.project_id !== undefined && input.project_id !== null) {
    projectId = assertUuid(input.project_id, 'project_id');
  }

  let parentId = null;
  if (input.parent_id !== undefined && input.parent_id !== null) {
    parentId = assertUuid(input.parent_id, 'parent_id');
  }

  if (input.sort_order !== undefined && input.sort_order !== null) {
    const sortOrder = assertInteger(input.sort_order, 'sort_order');
    if (sortOrder < 0) {
      throw new ValidationError('sort_order must be >= 0', {
        code: 'INVALID_SORT_ORDER',
        field: 'sort_order',
      });
    }
  }

  if (input.description !== undefined && input.description !== null) {
    if (typeof input.description !== 'string' || input.description.length > 2000) {
      throw new ValidationError('description must be a string up to 2000 characters', {
        code: 'INVALID_DESCRIPTION',
        field: 'description',
      });
    }
  }

  return {
    ...input,
    node_type: nodeType,
    display_name: displayName,
    ...(nodeKey !== null ? { node_key: nodeKey } : {}),
    ...(projectId !== null ? { project_id: projectId } : {}),
    ...(parentId !== null ? { parent_id: parentId } : {}),
  };
}

function validatePortNumber(port, field = 'port') {
  assertInteger(port, field);
  if (port < 1 || port > 65535) {
    throw new ValidationError(`${field} must be between 1 and 65535`, {
      code: 'INVALID_PORT',
      field,
      details: { min: 1, max: 65535, value: port },
    });
  }
  return port;
}

function validateTcpEndpoint(ep) {
  assertObject(ep, 'endpoint');
  assertNonEmptyString(ep.host, 'endpoint.host', 255);
  validatePortNumber(ep.port, 'endpoint.port');
  if (ep.timeout_ms !== undefined && ep.timeout_ms !== null) {
    assertInteger(ep.timeout_ms, 'endpoint.timeout_ms');
    if (ep.timeout_ms < 100 || ep.timeout_ms > 300000) {
      throw new ValidationError('endpoint.timeout_ms must be between 100 and 300000', {
        code: 'INVALID_TIMEOUT_MS',
        field: 'endpoint.timeout_ms',
      });
    }
  }
}

function validateSerialEndpoint(ep) {
  assertObject(ep, 'endpoint');
  const serialPort = ep.port_path ?? ep.serial_port ?? ep.path ?? ep.com_port;
  assertNonEmptyString(serialPort, 'endpoint.port_path', 255);

  const baudRate = ep.baud_rate;
  assertInteger(baudRate, 'endpoint.baud_rate');
  if (baudRate < 300 || baudRate > 4000000) {
    throw new ValidationError('endpoint.baud_rate must be between 300 and 4000000', {
      code: 'INVALID_BAUD_RATE',
      field: 'endpoint.baud_rate',
    });
  }

  if (ep.data_bits !== undefined && ep.data_bits !== null) {
    if (!SERIAL_DATA_BITS.includes(ep.data_bits)) {
      throw new ValidationError(`endpoint.data_bits must be one of: ${SERIAL_DATA_BITS.join(', ')}`, {
        code: 'INVALID_DATA_BITS',
        field: 'endpoint.data_bits',
      });
    }
  }

  if (ep.stop_bits !== undefined && ep.stop_bits !== null) {
    if (!SERIAL_STOP_BITS.includes(ep.stop_bits)) {
      throw new ValidationError(`endpoint.stop_bits must be one of: ${SERIAL_STOP_BITS.join(', ')}`, {
        code: 'INVALID_STOP_BITS',
        field: 'endpoint.stop_bits',
      });
    }
  }

  if (ep.parity !== undefined && ep.parity !== null) {
    if (typeof ep.parity !== 'string' || !SERIAL_PARITIES.includes(ep.parity.toLowerCase())) {
      throw new ValidationError(`endpoint.parity must be one of: ${SERIAL_PARITIES.join(', ')}`, {
        code: 'INVALID_PARITY',
        field: 'endpoint.parity',
      });
    }
  }
}

function validateBrokerEndpoint(ep) {
  assertObject(ep, 'endpoint');
  const brokerUrl = ep.broker_url ?? ep.url;
  if (brokerUrl !== undefined && brokerUrl !== null) {
    const trimmed = assertNonEmptyString(brokerUrl, 'endpoint.broker_url', 2048);
    if (!BROKER_URL_REGEX.test(trimmed)) {
      throw new ValidationError('endpoint.broker_url must include a valid protocol scheme (e.g. mqtt://, mqtts://)', {
        code: 'INVALID_BROKER_URL',
        field: 'endpoint.broker_url',
      });
    }
  } else if (ep.host !== undefined && ep.host !== null) {
    assertNonEmptyString(ep.host, 'endpoint.host', 255);
    if (ep.port !== undefined && ep.port !== null) {
      validatePortNumber(ep.port, 'endpoint.port');
    }
  } else {
    throw new ValidationError('Broker endpoint requires broker_url (or url / host)', {
      code: 'MISSING_BROKER_ENDPOINT',
      field: 'endpoint.broker_url',
    });
  }

  if (ep.port !== undefined && ep.port !== null) {
    validatePortNumber(ep.port, 'endpoint.port');
  }
}

/**
 * Validates a device input including `device_key`, `display_name`, `protocol_code`,
 * `transport_kind`, and matching endpoint payload for `tcp`, `serial`, or `broker`.
 */
export function validateDeviceInput(input) {
  assertObject(input, 'device');

  const deviceKey = assertSafeIdentifier(input.device_key, 'device_key');
  const displayName = assertNonEmptyString(input.display_name, 'display_name', 200);

  if (typeof input.protocol_code !== 'string' || !PROTOCOL_CODE_REGEX.test(input.protocol_code)) {
    throw new ValidationError('protocol_code must be a valid protocol identifier', {
      code: 'INVALID_PROTOCOL_CODE',
      field: 'protocol_code',
    });
  }

  const transportKind = assertEnumValue(
    input.transport_kind,
    TRANSPORT_KIND_SET,
    TRANSPORT_KINDS,
    'transport_kind',
    'INVALID_TRANSPORT_KIND'
  );

  if (input.project_id !== undefined && input.project_id !== null) {
    assertUuid(input.project_id, 'project_id');
  }
  if (input.asset_node_id !== undefined && input.asset_node_id !== null) {
    assertUuid(input.asset_node_id, 'asset_node_id');
  }
  if (input.poll_ms !== undefined && input.poll_ms !== null) {
    assertIntervalMs(input.poll_ms, 'poll_ms');
  }

  if (transportKind === 'tcp') {
    const ep = input.tcp_endpoint ?? input.endpoint ?? input.endpoint_json ?? input;
    validateTcpEndpoint(ep);
  } else if (transportKind === 'serial') {
    const ep = input.serial_endpoint ?? input.endpoint ?? input.endpoint_json ?? input;
    validateSerialEndpoint(ep);
  } else if (transportKind === 'broker') {
    const ep = input.broker_endpoint ?? input.endpoint ?? input.endpoint_json ?? input;
    validateBrokerEndpoint(ep);
  } else if (transportKind === 'native') {
    const ep = input.endpoint ?? input.endpoint_json;
    if (ep !== undefined && ep !== null) {
      assertObject(ep, 'endpoint');
    }
  }

  return {
    ...input,
    device_key: deviceKey,
    display_name: displayName,
    transport_kind: transportKind,
  };
}

/**
 * Validates a tag definition input: `tag_key`, `data_type`, `access_mode`,
 * `write_min <= write_max`, `poll_ms`, and optional `max_step_delta > 0`.
 */
export function validateTagInput(input) {
  assertObject(input, 'tag');

  const tagKey = assertSafeIdentifier(input.tag_key, 'tag_key');

  if (typeof input.data_type !== 'string' || !TAG_DATA_TYPE_SET.has(input.data_type.toLowerCase())) {
    throw new ValidationError(
      `data_type must be one of: ${TAG_DATA_TYPES.join(', ')}`,
      {
        code: 'INVALID_DATA_TYPE',
        field: 'data_type',
        details: { allowed: TAG_DATA_TYPES },
      }
    );
  }
  const dataType = input.data_type.toLowerCase();

  const accessMode = assertEnumValue(
    input.access_mode,
    ACCESS_MODE_SET,
    ACCESS_MODES,
    'access_mode',
    'INVALID_ACCESS_MODE'
  );

  if (input.display_name !== undefined && input.display_name !== null) {
    assertNonEmptyString(input.display_name, 'display_name', 200);
  }
  if (input.project_id !== undefined && input.project_id !== null) {
    assertUuid(input.project_id, 'project_id');
  }
  if (input.device_id !== undefined && input.device_id !== null) {
    assertUuid(input.device_id, 'device_id');
  }
  if (input.asset_node_id !== undefined && input.asset_node_id !== null) {
    assertUuid(input.asset_node_id, 'asset_node_id');
  }
  if (input.interlock_tag_id !== undefined && input.interlock_tag_id !== null) {
    assertUuid(input.interlock_tag_id, 'interlock_tag_id');
  }

  if (input.write_min !== undefined && input.write_min !== null) {
    assertFiniteNumber(input.write_min, 'write_min');
  }
  if (input.write_max !== undefined && input.write_max !== null) {
    assertFiniteNumber(input.write_max, 'write_max');
  }
  if (
    input.write_min !== undefined &&
    input.write_min !== null &&
    input.write_max !== undefined &&
    input.write_max !== null &&
    input.write_min > input.write_max
  ) {
    throw new ValidationError('write_min must be <= write_max', {
      code: 'INVALID_WRITE_RANGE',
      field: 'write_min',
      details: { write_min: input.write_min, write_max: input.write_max },
    });
  }

  if (input.poll_ms !== undefined && input.poll_ms !== null) {
    assertIntervalMs(input.poll_ms, 'poll_ms');
  }

  if (input.max_step_delta !== undefined && input.max_step_delta !== null) {
    assertFiniteNumber(input.max_step_delta, 'max_step_delta');
    if (input.max_step_delta <= 0) {
      throw new ValidationError('max_step_delta must be > 0', {
        code: 'INVALID_MAX_STEP_DELTA',
        field: 'max_step_delta',
      });
    }
  }

  if (input.write_confirm_required !== undefined && input.write_confirm_required !== null) {
    if (typeof input.write_confirm_required !== 'boolean') {
      throw new ValidationError('write_confirm_required must be a boolean', {
        code: 'INVALID_BOOLEAN',
        field: 'write_confirm_required',
      });
    }
  }

  return {
    ...input,
    tag_key: tagKey,
    data_type: dataType,
    access_mode: accessMode,
  };
}

/**
 * Validates a historian storage policy input:
 * `storage_mode`, `interval_ms`, `cov_deadband >= 0`, `sample_strategy`, `retention_days >= 1`.
 */
export function validateStoragePolicyInput(input) {
  assertObject(input, 'storagePolicy');

  if (input.policy_key !== undefined && input.policy_key !== null) {
    assertSafeIdentifier(input.policy_key, 'policy_key');
  }
  if (input.name !== undefined && input.name !== null) {
    assertNonEmptyString(input.name, 'name', 200);
  }
  if (input.display_name !== undefined && input.display_name !== null) {
    assertNonEmptyString(input.display_name, 'display_name', 200);
  }

  const storageMode = assertEnumValue(
    input.storage_mode,
    STORAGE_MODE_SET,
    STORAGE_MODES,
    'storage_mode',
    'INVALID_STORAGE_MODE'
  );

  if (storageMode === 'periodic' || storageMode === 'cov_with_heartbeat') {
    assertIntervalMs(input.interval_ms, 'interval_ms');
  } else if (input.interval_ms !== undefined && input.interval_ms !== null) {
    assertIntervalMs(input.interval_ms, 'interval_ms');
  }

  if (input.cov_deadband !== undefined && input.cov_deadband !== null) {
    assertFiniteNumber(input.cov_deadband, 'cov_deadband');
    if (input.cov_deadband < 0) {
      throw new ValidationError('cov_deadband must be >= 0', {
        code: 'INVALID_COV_DEADBAND',
        field: 'cov_deadband',
      });
    }
  }

  let sampleStrategy = input.sample_strategy;
  if (storageMode !== 'disabled' || input.sample_strategy !== undefined) {
    sampleStrategy = assertEnumValue(
      input.sample_strategy,
      SAMPLE_STRATEGY_SET,
      SAMPLE_STRATEGIES,
      'sample_strategy',
      'INVALID_SAMPLE_STRATEGY'
    );
  }

  if (storageMode !== 'disabled' || input.retention_days !== undefined) {
    assertInteger(input.retention_days, 'retention_days');
    if (input.retention_days < 1) {
      throw new ValidationError('retention_days must be an integer >= 1', {
        code: 'INVALID_RETENTION_DAYS',
        field: 'retention_days',
      });
    }
  }

  return {
    ...input,
    storage_mode: storageMode,
    ...(sampleStrategy !== undefined ? { sample_strategy: sampleStrategy } : {}),
  };
}

/**
 * Validates a custom field definition input:
 * `entity_type`, `field_key`, `label`, `value_type`, `allowed_values_json`.
 */
export function validateCustomFieldDefInput(input) {
  assertObject(input, 'customFieldDef');

  const entityType = assertEnumValue(
    input.entity_type,
    CUSTOM_FIELD_ENTITY_TYPE_SET,
    CUSTOM_FIELD_ENTITY_TYPES,
    'entity_type',
    'INVALID_ENTITY_TYPE'
  );

  const fieldKey = assertSafeIdentifier(input.field_key, 'field_key');
  const label = assertNonEmptyString(input.label, 'label', 200);

  const valueType = assertEnumValue(
    input.value_type,
    CUSTOM_FIELD_VALUE_TYPE_SET,
    CUSTOM_FIELD_VALUE_TYPES,
    'value_type',
    'INVALID_VALUE_TYPE'
  );

  const allowed = input.allowed_values_json;
  if (valueType === 'enum') {
    if (!Array.isArray(allowed) || allowed.length === 0) {
      throw new ValidationError(
        'allowed_values_json must be a non-empty array when value_type is enum',
        {
          code: 'INVALID_ALLOWED_VALUES',
          field: 'allowed_values_json',
        }
      );
    }
    for (let i = 0; i < allowed.length; i += 1) {
      const item = allowed[i];
      if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') {
        throw new ValidationError(
          `allowed_values_json[${i}] must be a primitive string, number, or boolean`,
          {
            code: 'INVALID_ALLOWED_VALUE_ITEM',
            field: 'allowed_values_json',
          }
        );
      }
    }
  } else if (allowed !== undefined && allowed !== null && !Array.isArray(allowed)) {
    throw new ValidationError('allowed_values_json must be an array or null', {
      code: 'INVALID_ALLOWED_VALUES',
      field: 'allowed_values_json',
    });
  }

  if (input.is_required !== undefined && input.is_required !== null && typeof input.is_required !== 'boolean') {
    throw new ValidationError('is_required must be a boolean', {
      code: 'INVALID_BOOLEAN',
      field: 'is_required',
    });
  }

  return {
    ...input,
    entity_type: entityType,
    field_key: fieldKey,
    label,
    value_type: valueType,
  };
}

/**
 * Validates an ISA-18.2 alarm rule definition including chatter protection fields
 * (`chatter_window_sec >= 0`, `chatter_max_count >= 0`).
 */
export function validateAlarmRuleInput(input) {
  assertObject(input, 'alarmRule');

  if (input.rule_key !== undefined && input.rule_key !== null) {
    assertSafeIdentifier(input.rule_key, 'rule_key');
  }
  if (input.display_name !== undefined && input.display_name !== null) {
    assertNonEmptyString(input.display_name, 'display_name', 200);
  }
  if (input.name !== undefined && input.name !== null) {
    assertNonEmptyString(input.name, 'name', 200);
  }
  if (input.project_id !== undefined && input.project_id !== null) {
    assertUuid(input.project_id, 'project_id');
  }
  if (input.tag_id !== undefined && input.tag_id !== null) {
    assertUuid(input.tag_id, 'tag_id');
  }

  const limitType = assertEnumValue(
    input.limit_type,
    ALARM_LIMIT_TYPE_SET,
    ALARM_LIMIT_TYPES,
    'limit_type',
    'INVALID_ALARM_LIMIT_TYPE'
  );

  const priority = assertEnumValue(
    input.priority,
    ALARM_PRIORITY_SET,
    ALARM_PRIORITIES,
    'priority',
    'INVALID_ALARM_PRIORITY'
  );

  const thresholdValue = input.setpoint ?? input.threshold ?? input.limit_value;
  if (limitType !== 'STATE') {
    assertFiniteNumber(thresholdValue, input.setpoint !== undefined ? 'setpoint' : 'threshold');
  } else if (thresholdValue === undefined || thresholdValue === null) {
    if (input.state_value === undefined || input.state_value === null) {
      throw new ValidationError('STATE alarm rule requires setpoint, threshold, or state_value', {
        code: 'MISSING_ALARM_SETPOINT',
        field: 'setpoint',
      });
    }
  }

  if (input.deadband !== undefined && input.deadband !== null) {
    assertFiniteNumber(input.deadband, 'deadband');
    if (input.deadband < 0) {
      throw new ValidationError('deadband must be >= 0', {
        code: 'INVALID_DEADBAND',
        field: 'deadband',
      });
    }
  }

  for (const delayField of ['on_delay_ms', 'off_delay_ms', 'on_delay_sec', 'off_delay_sec']) {
    if (input[delayField] !== undefined && input[delayField] !== null) {
      assertFiniteNumber(input[delayField], delayField);
      if (input[delayField] < 0) {
        throw new ValidationError(`${delayField} must be >= 0`, {
          code: 'INVALID_ALARM_DELAY',
          field: delayField,
        });
      }
    }
  }

  if (input.chatter_window_sec !== undefined && input.chatter_window_sec !== null) {
    assertFiniteNumber(input.chatter_window_sec, 'chatter_window_sec');
    if (input.chatter_window_sec < 0) {
      throw new ValidationError('chatter_window_sec must be >= 0', {
        code: 'INVALID_CHATTER_WINDOW',
        field: 'chatter_window_sec',
      });
    }
  }

  if (input.chatter_max_count !== undefined && input.chatter_max_count !== null) {
    assertInteger(input.chatter_max_count, 'chatter_max_count');
    if (input.chatter_max_count < 0) {
      throw new ValidationError('chatter_max_count must be an integer >= 0', {
        code: 'INVALID_CHATTER_MAX_COUNT',
        field: 'chatter_max_count',
      });
    }
  }

  if (input.suppression_state !== undefined && input.suppression_state !== null) {
    assertEnumValue(
      input.suppression_state,
      SUPPRESSION_STATE_SET,
      SUPPRESSION_STATES,
      'suppression_state',
      'INVALID_SUPPRESSION_STATE'
    );
  }

  for (const textField of ['consequence_text', 'corrective_action', 'response_guidance', 'message_template']) {
    if (input[textField] !== undefined && input[textField] !== null) {
      if (typeof input[textField] !== 'string' || input[textField].length > 2000) {
        throw new ValidationError(`${textField} must be a string up to 2000 characters`, {
          code: 'INVALID_GUIDANCE_TEXT',
          field: textField,
        });
      }
    }
  }

  return {
    ...input,
    limit_type: limitType,
    priority,
  };
}

/**
 * Validates a supervisory control write operation against tag safety constraints:
 * `access_mode`, `write_min`/`write_max`, `max_step_delta`, `write_confirm_required`,
 * and `interlock_tag_id`.
 */
export function validateWriteOperation({
  tag,
  currentValue,
  targetValue,
  confirmed = false,
  interlockOk = true,
} = {}) {
  assertObject(tag, 'tag');

  if (tag.access_mode === 'read') {
    throw new ValidationError('Tag is read-only and does not permit write operations', {
      code: 'TAG_READ_ONLY',
      field: 'access_mode',
      details: { tagKey: tag.tag_key ?? null },
    });
  }

  if (tag.access_mode !== undefined && !ACCESS_MODE_SET.has(tag.access_mode)) {
    throw new ValidationError(`Invalid tag access_mode: ${tag.access_mode}`, {
      code: 'INVALID_ACCESS_MODE',
      field: 'access_mode',
    });
  }

  if (targetValue === undefined || targetValue === null) {
    throw new ValidationError('targetValue is required for write operations', {
      code: 'MISSING_TARGET_VALUE',
      field: 'targetValue',
    });
  }

  if (tag.interlock_tag_id !== undefined && tag.interlock_tag_id !== null && interlockOk !== true) {
    throw new ValidationError('Write operation blocked by safety interlock', {
      code: 'WRITE_INTERLOCK_BLOCKED',
      field: 'interlockOk',
      details: { interlockTagId: tag.interlock_tag_id },
    });
  }

  if (tag.write_confirm_required === true && confirmed !== true) {
    throw new ValidationError('Write operation requires explicit operator confirmation', {
      code: 'WRITE_CONFIRMATION_REQUIRED',
      field: 'confirmed',
    });
  }

  const hasNumericBounds =
    (tag.write_min !== undefined && tag.write_min !== null) ||
    (tag.write_max !== undefined && tag.write_max !== null) ||
    (tag.max_step_delta !== undefined && tag.max_step_delta !== null);

  let delta = null;

  if (hasNumericBounds) {
    assertFiniteNumber(targetValue, 'targetValue');

    if (tag.write_min !== undefined && tag.write_min !== null && targetValue < tag.write_min) {
      throw new ValidationError(
        `targetValue (${targetValue}) is below write_min (${tag.write_min})`,
        {
          code: 'WRITE_BELOW_MIN',
          field: 'targetValue',
          details: { targetValue, writeMin: tag.write_min },
        }
      );
    }

    if (tag.write_max !== undefined && tag.write_max !== null && targetValue > tag.write_max) {
      throw new ValidationError(
        `targetValue (${targetValue}) exceeds write_max (${tag.write_max})`,
        {
          code: 'WRITE_ABOVE_MAX',
          field: 'targetValue',
          details: { targetValue, writeMax: tag.write_max },
        }
      );
    }

    if (tag.max_step_delta !== undefined && tag.max_step_delta !== null) {
      assertFiniteNumber(tag.max_step_delta, 'tag.max_step_delta');
      if (tag.max_step_delta <= 0) {
        throw new ValidationError('tag.max_step_delta must be > 0', {
          code: 'INVALID_MAX_STEP_DELTA',
          field: 'tag.max_step_delta',
        });
      }

      if (currentValue !== undefined && currentValue !== null) {
        assertFiniteNumber(currentValue, 'currentValue');
        delta = Math.abs(targetValue - currentValue);
        if (delta > tag.max_step_delta) {
          throw new ValidationError(
            `Step change (${delta}) exceeds max_step_delta (${tag.max_step_delta})`,
            {
              code: 'WRITE_STEP_DELTA_EXCEEDED',
              field: 'targetValue',
              details: {
                currentValue,
                targetValue,
                delta,
                maxStepDelta: tag.max_step_delta,
              },
            }
          );
        }
      }
    }
  }

  return {
    valid: true,
    targetValue,
    delta,
  };
}
