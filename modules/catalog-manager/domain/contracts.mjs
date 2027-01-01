// Pure domain contracts, limits, and protocol/interface defaults for Catalog Manager.
// STRICTLY PURE: zero Node built-in, database, filesystem, or HTTP imports.

export const CATALOG_LIMITS = Object.freeze({
  MAX_CSV_BYTES: 8 * 1024 * 1024,
  MAX_CSV_ROWS: 20000,
  MAX_NAME_LEN: 140,
  MAX_CODE_LEN: 80,
  PREVIEW_SAMPLE_ROWS: 50,
});

export const DEFAULT_PHYSICAL_INTERFACE = Object.freeze({
  code: 'ETHERNET',
  name: 'Ethernet',
});

export const PROTOCOL_INTERFACE_DEFAULTS = Object.freeze({
  MODBUS_RTU: Object.freeze({ code: 'RS485', name: 'RS-485' }),
  MODBUS_ASCII: Object.freeze({ code: 'RS485', name: 'RS-485' }),
  BACNET_MSTP: Object.freeze({ code: 'RS485', name: 'RS-485' }),
  DNP3_SERIAL: Object.freeze({ code: 'RS485', name: 'RS-485' }),
  MODBUS_TCP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  SIEMENS_S7: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  OPC_UA: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  OPC_UA_NATIVE: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  MQTT: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  ETHERNET_IP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  DNP3_TCP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  SLMP_TCP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  RAW_TCP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  TCP_JSON: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  BACNET_IP: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  PROFINET: Object.freeze({ code: 'ETHERNET', name: 'Ethernet' }),
  ETHERCAT: Object.freeze({ code: 'ETHERCAT', name: 'EtherCAT' }),
  MP_BUS: Object.freeze({ code: 'MP_BUS', name: 'MP-Bus' }),
});

export const MODBUS_PROTOCOL_CODES = Object.freeze(
  new Set(['MODBUS_RTU', 'MODBUS_TCP', 'MODBUS_ASCII'])
);

export const MODBUS_MEMORY_AREAS = Object.freeze({
  HOLDING_REGISTER: 'holding_register',
  INPUT_REGISTER: 'input_register',
  COIL: 'coil',
  DISCRETE_INPUT: 'discrete_input',
});

export const DATA_TYPE_ALIASES = Object.freeze({
  U16: 'UINT16',
  UINT16: 'UINT16',
  WORD: 'UINT16',
  UINT: 'UINT16',
  UNSIGNED16: 'UINT16',
  S16: 'INT16',
  INT16: 'INT16',
  INT: 'INT16',
  SHORT: 'INT16',
  SIGNED16: 'INT16',
  U32: 'UINT32',
  UINT32: 'UINT32',
  DWORD: 'UINT32',
  UDINT: 'UINT32',
  UNSIGNED32: 'UINT32',
  S32: 'INT32',
  INT32: 'INT32',
  DINT: 'INT32',
  LONG: 'INT32',
  SIGNED32: 'INT32',
  F32: 'FLOAT32',
  FLOAT: 'FLOAT32',
  FLOAT32: 'FLOAT32',
  REAL: 'FLOAT32',
  REAL32: 'FLOAT32',
  SINGLE: 'FLOAT32',
  NUMBER: 'FLOAT32',
  NUM: 'FLOAT32',
  F64: 'FLOAT64',
  DOUBLE: 'FLOAT64',
  FLOAT64: 'FLOAT64',
  LREAL: 'FLOAT64',
  REAL64: 'FLOAT64',
  BOOL: 'BOOL',
  BOOLEAN: 'BOOL',
  BIT: 'BOOL',
  COIL: 'BOOL',
  BINARY: 'BOOL',
  STRING: 'STRING',
  STR: 'STRING',
  TEXT: 'STRING',
  ASCII: 'STRING',
});

export const WORD_ORDER_ALIASES = Object.freeze({
  BE: 'BE',
  ABCD: 'BE',
  BIG: 'BE',
  BIG_ENDIAN: 'BE',
  BIGENDIAN: 'BE',
  AB: 'BE',
  LE: 'LE',
  DCBA: 'LE',
  LITTLE: 'LE',
  LITTLE_ENDIAN: 'LE',
  LITTLEENDIAN: 'LE',
  BA: 'LE',
  BE_SWAP: 'BE_SWAP',
  BESWAP: 'BE_SWAP',
  BADC: 'BE_SWAP',
  BIG_SWAP: 'BE_SWAP',
  MID_BIG: 'BE_SWAP',
  LE_SWAP: 'LE_SWAP',
  LESWAP: 'LE_SWAP',
  CDAB: 'LE_SWAP',
  LITTLE_SWAP: 'LE_SWAP',
  MID_LITTLE: 'LE_SWAP',
  WORD_SWAP: 'LE_SWAP',
});
