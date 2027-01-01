// MERGE AI SCADA SYSTEM BUILDER — Real Industrial Communication API (Read & Write, Zero Simulator, SQLite-Backed)
// Wraps AI SCADA SYSTEM BUILDER's CommunicationManager + real protocol drivers (Modbus TCP/RTU/ASCII, S7, OPC UA, MQTT, Raw TCP, BACnet MS/TP, SLMP TCP, EtherCAT + .ngxdriver plugins).

import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readJsonRequest } from './readJsonRequest.mjs';
import { CommunicationManager, bacnetPointKey } from './communication/manager.mjs';
import { registerCount, validateConfig, validateDevice } from './communication/config.mjs';
import { getDriverDefinition } from './communication/pluginRegistry.mjs';
import { openDriver } from './communication/drivers.mjs';
import { acquireSerial, isSerialModbus, portKey, serialFrameGapMs } from './communication/serialBus.mjs';
import { validateMqttPublish } from './communication/mqttTelemetry.mjs';
import { modbusWriteAllowed, registryRevision, slmpWriteAllowed } from './communication/registry.mjs';
import { isOpcUaProtocol } from './communication/nativeOpcUa.mjs';
import { canWriteSlmp, slmpRange } from './communication/slmpWrite.mjs';
import {
  getCommSettings,
  saveCommSettings,
  getSelectableDriverDefinitions,
  getProtocolCatalogList,
  getCatalogProfileDetail,
} from './merge-sqlite-catalog.mjs';

const execFileAsync = promisify(execFile);

function rejectGeneratedProtocol(raw) {
  if (Array.isArray(raw?.devices) && raw.devices.some(d => d?.protocol === 'generated')) {
    const err = new Error('Simulated / generated devices are disabled in MERGE AI SCADA SYSTEM BUILDER. Configure a real industrial protocol.');
    err.status = 400;
    throw err;
  }
}

function validateRealConfig(raw) {
  rejectGeneratedProtocol(raw);
  return validateConfig(raw);
}

async function pingDevice(device) {
  if (!device.host) throw new Error('Ping is available for Ethernet/TCP devices. Serial devices use COM Port Test or Read Test.');
  const args = process.platform === 'win32'
    ? ['-n', '1', '-w', String(device.timeoutMs), device.host]
    : ['-c', '1', '-W', String(Math.ceil(device.timeoutMs / 1000)), device.host];
  try {
    const result = await execFileAsync('ping', args, { shell: false, windowsHide: true, timeout: device.timeoutMs + 1500, maxBuffer: 16384 });
    const output = String(result.stdout ?? '');
    const passed = /ttl[=:]/i.test(output);
    const timeMatch = output.match(/time[=<]\s*([\d.]+)\s*ms/i);
    const detail = passed
      ? `Host ${device.host} reachable${timeMatch ? ` (${timeMatch[1]} ms)` : ''}.`
      : `No ICMP reply received from ${device.host}.`;
    return { ok: true, passed, test: 'ping', detail };
  } catch {
    return {
      ok: true,
      passed: false,
      test: 'ping',
      detail: `ICMP ping to ${device.host} timed out or host unreachable.`,
    };
  }
}

function testPort(device) {
  if (device.rawListenAddress) throw new Error('Use Connect to listen for incoming Raw TCP connections on this PC.');
  if (!device.host) throw new Error('Port Test is available for Ethernet/TCP devices.');
  return new Promise(resolve => {
    const start = Date.now();
    const socket = net.createConnection({ host: device.host, port: device.port });
    let done = false;
    const finish = (passed, detail) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ ok: true, test: 'port', passed, detail, elapsedMs: Date.now() - start });
    };
    const timer = setTimeout(() => finish(false, `TCP connection to ${device.host}:${device.port} timed out.`), device.timeoutMs);
    socket.once('connect', () => finish(true, `TCP connection accepted by ${device.host}:${device.port}.`));
    socket.once('error', error => finish(false, error.message));
  });
}

async function testSerial(device, mappings, test) {
  const start = Date.now();
  const unit = `Slave ${device.unitId} on ${device.serialPath}`;
  const result = (passed, detail) => ({
    ok: true,
    passed,
    test: test === 'port' ? 'COM port' : device.protocol === 'modbus-ascii' ? 'ASCII ping' : 'RTU ping',
    detail,
    elapsedMs: Date.now() - start,
  });
  let bus;
  try {
    const ModbusClient = (await import('modbus-serial')).default;
    bus = await acquireSerial(device, ModbusClient, undefined, { diagnostic: true });
    if (test === 'port') return result(true, `${device.serialPath} opened with configured serial framing.`);
    const point = mappings.find(m => m.deviceId === device.id && m.enabled !== false && m.access !== 'write');
    if (!point && device.protocol === 'modbus-ascii') return result(false, 'Register a readable Modbus ASCII tag to test the slave.');
    const probe = point ? `${point.tag} (${point.area} ${point.address})` : 'basic device identification (FC43/14)';
    return await bus.run(async client => {
      try {
        if (point) {
          const method = { holding: 'readHoldingRegisters', input: 'readInputRegisters', coil: 'readCoils', discrete: 'readDiscreteInputs' }[point.area];
          await client[method](point.address, registerCount(point));
        } else {
          await client.readDeviceIdentification(1, 0);
        }
        return result(true, `${unit} replied to ${probe}.`);
      } catch (error) {
        if (Number.isInteger(error.modbusCode) && error.modbusCode > 0 && error.modbusCode < 10) {
          return result(true, `${unit} replied with Modbus exception ${error.modbusCode} for ${probe}.`);
        }
        return result(false, `${unit} · ${probe} · ${error.message}`);
      } finally {
        await new Promise(r => setTimeout(r, serialFrameGapMs(device)));
      }
    });
  } catch (error) {
    return result(false, `${device.serialPath} · ${error.message}`);
  } finally {
    await bus?.close();
  }
}

async function readTest(config, mappingId) {
  const mapping = config.mappings.find(x => x.id === mappingId);
  if (!mapping) throw new Error('Select a registered tag for Read Test.');
  if (mapping.access === 'write') throw new Error('Write-only tags do not support Read Test.');
  const device = config.devices.find(x => x.id === mapping.deviceId);
  if (!device) throw new Error('Device not found for this mapping.');
  let driver;
  let sample;
  try {
    driver = await openDriver(device, [mapping], (_m, value, error) => { sample = { value, error }; });
    await driver.poll();
    const deadline = Date.now() + device.timeoutMs;
    while (!sample && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
    return {
      ok: true,
      test: 'read',
      passed: !!sample && !sample.error,
      value: sample?.value,
      detail: sample?.error || (sample ? `${mapping.tag} = ${String(sample.value)}` : 'No mapped data received before timeout.'),
    };
  } catch (error) {
    return { ok: true, test: 'read', passed: false, detail: String(error.message).slice(0, 300) };
  } finally {
    if (device.protocol === 'bacnet-mstp' || device.protocol === 'dnp3-serial') await driver?.close();
    else driver?.close();
  }
}

function defaultWriteRangeForType(type) {
  switch (type) {
    case 'int16': return { min: -32768, max: 32767 };
    case 'uint16': return { min: 0, max: 65535 };
    case 'int32': return { min: -2147483648, max: 2147483647 };
    case 'uint32': return { min: 0, max: 4294967295 };
    case 'float32':
    case 'float64':
    case 'number':
      return { min: -1000000, max: 1000000 };
    default:
      return { min: 0, max: 65535 };
  }
}

function parseS7AddressString(rawAddr, fallbackType = 'int16') {
  const s = String(rawAddr || '').trim().toUpperCase().replace(/^%/, '');
  // DB2.DBW0 / DB1.DBX0.3 / DB1.DBD4 / DB1.DBB2
  let m = s.match(/^DB(\d+)\.DB([XBWDF])(\d+)(?:\.(\d+))?$/);
  if (m) {
    return {
      s7Area: 'DB',
      dbNumber: Number(m[1]),
      byteOffset: Number(m[3]),
      bitOffset: m[4] !== undefined ? Number(m[4]) : (fallbackType === 'boolean' ? 0 : undefined),
    };
  }
  // I0.0 / Q0.1 / M0.0 / MW0 / QW2 / MD4 / IB0
  m = s.match(/^([IQM])([BWDX]?)(\d+)(?:\.(\d+))?$/);
  if (m) {
    return {
      s7Area: m[1],
      byteOffset: Number(m[3]),
      bitOffset: m[4] !== undefined ? Number(m[4]) : (fallbackType === 'boolean' ? 0 : undefined),
    };
  }
  return null;
}

export function mapCatalogPointToMapping(device, pt, existingTags, seqIdx = 0) {
  const safeDevPrefix = String(device.name || 'Device').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'Device';
  const safePointCode = String(pt.pointCode || `PT_${pt.id}`).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || `PT_${pt.id}`;
  const baseTag = `${safeDevPrefix}.${safePointCode}`.slice(0, 140);
  let tag = baseTag;
  let n = 2;
  while (existingTags.has(tag)) {
    tag = `${baseTag}_${n++}`.slice(0, 158);
  }
  existingTags.add(tag);

  const rawAccess = pt.readAllowed && pt.writeAllowed ? 'read-write' : pt.writeAllowed ? 'write' : 'read';
  const id = `map_${device.id}_${pt.id}_${seqIdx}_${Date.now().toString(36).slice(-4)}`.slice(0, 80);
  const cleanDisplayName = pt.name && String(pt.name).trim() ? String(pt.name).trim().slice(0, 155) : undefined;
  const cleanUnit = pt.unit && String(pt.unit).trim() ? String(pt.unit).trim().slice(0, 75) : undefined;
  const scaleNum = Number.isFinite(Number(pt.scale)) && Number(pt.scale) !== 0 ? Number(pt.scale) : 1;
  const offsetNum = Number.isFinite(Number(pt.offset)) ? Number(pt.offset) : 0;

  if (pt.modbus && device.protocol.startsWith('modbus')) {
    const areaMap = {
      holding_register: 'holding',
      input_register: 'input',
      coil: 'coil',
      discrete_input: 'discrete',
    };
    const typeMap = {
      BOOL: 'boolean',
      UINT16: 'uint16',
      INT16: 'int16',
      UINT32: 'uint32',
      INT32: 'int32',
      FLOAT32: 'float32',
      FLOAT64: 'float64',
    };
    const area = areaMap[pt.modbus.memoryArea] || 'holding';
    let type = typeMap[String(pt.dataType || '').toUpperCase()] || (area === 'coil' || area === 'discrete' ? 'boolean' : 'uint16');
    if ((area === 'coil' || area === 'discrete') && type !== 'boolean') type = 'boolean';
    const orderMap = { BE: 'ABCD', LE: 'DCBA', BE_SWAP: 'BADC', LE_SWAP: 'CDAB' };
    const byteOrder = orderMap[pt.modbus.wordOrder] || pt.modbus.wordOrder || 'ABCD';
    const isAscii = device.protocol === 'modbus-ascii';

    // Determine valid write capability per config.mjs rules
    let access = rawAccess;
    const canWriteArea = area === 'coil' || (area === 'holding' && type !== 'boolean' && (type !== 'float64' || isAscii));
    if (!canWriteArea && (access === 'write' || access === 'read-write')) {
      access = 'read';
    }
    const writable = access === 'write' || access === 'read-write';
    const regWidth = type === 'float64' ? 4 : (['uint32', 'int32', 'float32'].includes(type) ? 2 : 1);
    const allowedFcs = area === 'coil' ? [5, 15] : (regWidth === 1 ? [6, 16] : [16]);
    let writeFc = Number(pt.modbus.writeFunctionCode || allowedFcs[0]);
    if (!allowedFcs.includes(writeFc)) writeFc = allowedFcs[0];

    const m = {
      id,
      deviceId: device.id,
      tag,
      type,
      area,
      address: Number(pt.modbus.wireAddress),
      byteOrder: ['ABCD', 'CDAB', 'BADC', 'DCBA'].includes(byteOrder) ? byteOrder : 'ABCD',
      scale: scaleNum,
      offset: offsetNum,
      access,
      enabled: true,
      profilePointId: String(pt.id),
    };
    if (cleanDisplayName) m.displayName = cleanDisplayName;
    if (cleanUnit) m.unit = cleanUnit;
    if (writable) {
      m.writeEnabled = true;
      m.writeFunctionCode = writeFc;
      if (type !== 'boolean') {
        const defRange = defaultWriteRangeForType(type);
        const wMin = Number.isFinite(Number(pt.defaults?.writeMin)) && pt.defaults?.writeMin !== null && pt.defaults?.writeMin !== '' ? Number(pt.defaults.writeMin) : defRange.min;
        const wMax = Number.isFinite(Number(pt.defaults?.writeMax)) && pt.defaults?.writeMax !== null && pt.defaults?.writeMax !== '' ? Number(pt.defaults.writeMax) : defRange.max;
        m.writeMin = Math.min(wMin, wMax);
        m.writeMax = Math.max(wMin, wMax);
      }
    }
    return m;
  }

  // Siemens S7 native profile mapping (parses DB2.DBW0 / I0.0 / Q0.0 / MW0 etc.)
  if (device.protocol === 'siemens-s7') {
    const s7TypeMap = { BOOL: 'boolean', INT16: 'int16', INT: 'int16', UINT16: 'uint16', WORD: 'uint16', INT32: 'int32', DINT: 'int32', UINT32: 'uint32', DWORD: 'uint32', FLOAT32: 'float32', REAL: 'float32' };
    const type = s7TypeMap[String(pt.dataType || '').toUpperCase()] || 'int16';
    const rawAddr = pt.nativeMapping?.mappingFields?.address || pt.nativeMapping?.displayAddress || '';
    const parsed = parseS7AddressString(rawAddr, type) || { s7Area: 'DB', dbNumber: 1, byteOffset: seqIdx * 2, bitOffset: type === 'boolean' ? 0 : undefined };
    const access = parsed.s7Area === 'I' ? 'read' : (rawAccess === 'read' ? 'read' : 'read-write');
    const m = {
      id,
      deviceId: device.id,
      tag,
      type,
      s7Area: parsed.s7Area,
      byteOffset: parsed.byteOffset,
      scale: scaleNum,
      offset: offsetNum,
      access,
      enabled: true,
      profilePointId: String(pt.id),
    };
    if (parsed.s7Area === 'DB') m.dbNumber = parsed.dbNumber || 1;
    if (type === 'boolean') m.bitOffset = parsed.bitOffset ?? 0;
    if (access === 'read-write' && type !== 'boolean') {
      const defRange = defaultWriteRangeForType(type);
      const wMin = Number.isFinite(Number(pt.defaults?.writeMin)) && pt.defaults?.writeMin !== null && pt.defaults?.writeMin !== '' ? Number(pt.defaults.writeMin) : defRange.min;
      const wMax = Number.isFinite(Number(pt.defaults?.writeMax)) && pt.defaults?.writeMax !== null && pt.defaults?.writeMax !== '' ? Number(pt.defaults.writeMax) : defRange.max;
      m.writeMin = Math.min(wMin, wMax);
      m.writeMax = Math.max(wMin, wMax);
    }
    if (cleanDisplayName) m.displayName = cleanDisplayName;
    if (cleanUnit) m.unit = cleanUnit;
    return m;
  }

  // Built-in MQTT / TCP JSON mappings (not plugin drivers; validated via config.mjs topic/path rules)
  if (device.protocol === 'mqtt' || device.protocol === 'tcp-json') {
    const rawFields = pt.nativeMapping?.mappingFields ? { ...pt.nativeMapping.mappingFields } : {};
    const builtinTypeMap = {
      BOOL: 'boolean',
      UINT16: 'uint16',
      INT16: 'int16',
      UINT32: 'uint32',
      INT32: 'int32',
      FLOAT32: 'float32',
      FLOAT64: 'number',
      NUMBER: 'number',
      STRING: 'string',
    };
    const type = builtinTypeMap[String(pt.dataType || '').toUpperCase()]
      || (['boolean', 'uint16', 'int16', 'uint32', 'int32', 'float32', 'number', 'string'].includes(String(pt.dataType || '').toLowerCase())
        ? String(pt.dataType).toLowerCase()
        : 'number');
    // config.mjs allows access: 'read' for mqtt and tcp-json tag mappings (MQTT writes use /mqtt-publish)
    const m = {
      id,
      deviceId: device.id,
      tag,
      type,
      scale: scaleNum,
      offset: offsetNum,
      access: 'read',
      enabled: true,
      profilePointId: String(pt.id),
    };
    if (device.protocol === 'mqtt') {
      const rawTopic = String(rawFields.topic || rawFields.address || pt.nativeMapping?.displayAddress || pt.pointCode || tag)
        .trim()
        .replace(/[+#]+/g, '_')
        .slice(0, 512);
      m.topic = rawTopic || tag;
      m.path = String(rawFields.path || '').trim().slice(0, 160);
    } else {
      const rawPath = String(rawFields.path || rawFields.address || pt.nativeMapping?.displayAddress || pt.pointCode || tag)
        .trim()
        .slice(0, 160);
      m.path = rawPath || tag;
    }
    if (cleanDisplayName) m.displayName = cleanDisplayName;
    if (cleanUnit) m.unit = cleanUnit;
    return m;
  }

  // Native / plugin mapping (OPC UA, BACnet MS/TP, DNP3, EtherNet/IP, EtherCAT, SLMP TCP, Raw TCP, .ngxdriver)
  const resolvedPluginVer = device.protocolVersion || (device.protocol === 'opc-ua-native' ? '1.0.0' : undefined);
  const pluginDef = getDriverDefinition(device.protocol, resolvedPluginVer)?.manifest;
  const rawFields = pt.nativeMapping?.mappingFields ? { ...pt.nativeMapping.mappingFields } : {};
  const rawFieldsByNorm = new Map();
  for (const [rk, rv] of Object.entries(rawFields)) {
    if (rv !== undefined && rv !== null && rv !== '') {
      rawFieldsByNorm.set(String(rk).toLowerCase().replace(/[^a-z0-9]+/g, ''), rv);
    }
  }
  let driverFields = { ...rawFields };

  // Filter & normalize driverFields against plugin mappingSchema when available
  if (pluginDef?.mappingSchema?.properties) {
    const props = pluginDef.mappingSchema.properties;
    const filtered = {};
    for (const [k, spec] of Object.entries(props)) {
      const directVal = rawFields[k];
      const val = (directVal !== undefined && directVal !== null && directVal !== '')
        ? directVal
        : rawFieldsByNorm.get(String(k).toLowerCase().replace(/[^a-z0-9]+/g, ''));
      if (val !== undefined && val !== null && val !== '') {
        if (spec.type === 'integer' || spec.type === 'number') {
          const num = Number(val);
          if (Number.isFinite(num)) filtered[k] = num;
        } else if (spec.type === 'boolean') {
          filtered[k] = val === true || String(val).toLowerCase() === 'true';
        } else {
          filtered[k] = val;
        }
      } else if (spec.default !== undefined) {
        filtered[k] = spec.default;
      }
    }
    // OPC UA helper: map generic CSV "address" / displayAddress into nodeId when nodeId column was not explicitly named
    if (isOpcUaProtocol(device.protocol) && filtered.nodeId === undefined) {
      const fallbackNodeId = String(rawFields.nodeId || rawFields.address || pt.nativeMapping?.displayAddress || '').trim();
      if (fallbackNodeId) filtered.nodeId = fallbackNodeId;
    }
    // EtherNet/IP helper: map generic CSV "address" into tagName (symbolic) or pcccAddress (pccc)
    if (device.protocol === 'ethernet-ip') {
      const mode = String(filtered.addressMode || 'symbolic');
      const fallbackAddr = String(rawFields.address || pt.nativeMapping?.displayAddress || '').trim();
      if (mode === 'symbolic' && !filtered.tagName && fallbackAddr) filtered.tagName = fallbackAddr;
      if (mode === 'pccc' && !filtered.pcccAddress && fallbackAddr) filtered.pcccAddress = fallbackAddr;
    }
    // DNP3 helper: parse "BO:0" / "AO:1" / "AI:2" / "BI:3" style CSV address into pointGroup + pointIndex when not explicitly set
    if (device.protocol === 'dnp3-tcp' || device.protocol === 'dnp3-serial') {
      const explicitGroup = rawFields.pointGroup ?? rawFieldsByNorm.get('pointgroup');
      const explicitIndex = rawFields.pointIndex ?? rawFieldsByNorm.get('pointindex');
      if (!explicitGroup || explicitIndex === undefined || explicitIndex === null || explicitIndex === '') {
        const addrStr = String(rawFields.address || pt.nativeMapping?.displayAddress || '').trim();
        const dm = addrStr.match(/^(BI|BO|AI|AO|CTR|DBI)[:._\-\s](\d+)$/i);
        if (dm) {
          if (!explicitGroup) filtered.pointGroup = dm[1].toUpperCase();
          if (explicitIndex === undefined || explicitIndex === null || explicitIndex === '') {
            filtered.pointIndex = Number(dm[2]);
          }
        }
      }
    }
    // SLMP TCP helper: extract device/address from "D0" style address if schema wants deviceCode/headDevice or address
    if (device.protocol === 'slmp-tcp' && typeof rawFields.address === 'string') {
      const sm = rawFields.address.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
      if (sm) {
        if (props.device && filtered.device === undefined) filtered.device = sm[1];
        if (props.deviceCode && filtered.deviceCode === undefined) filtered.deviceCode = sm[1];
        if (props.address && props.address.type === 'integer') filtered.address = Number(sm[2]);
        if (props.headDevice && filtered.headDevice === undefined) filtered.headDevice = Number(sm[2]);
      }
    }
    driverFields = filtered;
  }

  const wireTypeMap = { BOOL: 'boolean', INT8: 'int16', UINT8: 'uint16', INT16: 'int16', UINT16: 'uint16', INT32: 'int32', UINT32: 'uint32', REAL32: 'float32', FLOAT32: 'float32', STRING: 'string' };
  let typeNorm = wireTypeMap[String(driverFields.wireType || pt.dataType || '').toUpperCase()]
    || (['boolean', 'uint16', 'int16', 'uint32', 'int32', 'float32', 'number', 'string'].includes(String(pt.dataType || '').toLowerCase())
      ? String(pt.dataType).toLowerCase()
      : 'number');
  if (pluginDef?.dataTypes?.length && !pluginDef.dataTypes.includes(typeNorm)) {
    typeNorm = pluginDef.dataTypes[0];
  }

  // Enforce exact access rules matching server/communication/config.mjs so every mapped tag passes validateConfig
  let access = rawAccess;
  if (device.protocol === 'ethercat') {
    if (driverFields.area === 'input') access = 'read';
    else if (driverFields.area === 'output') access = 'write';
  } else if (device.protocol === 'bacnet-mstp') {
    if (driverFields.propertyId !== 85 || driverFields.priority === 6) access = 'read';
  } else if (device.protocol === 'dnp3-tcp' || device.protocol === 'dnp3-serial') {
    const grp = String(driverFields.pointGroup || '').toUpperCase();
    if ((access === 'write' || access === 'read-write') && grp !== 'BO' && grp !== 'AO') {
      access = 'read';
    }
  } else if (device.protocol === 'ethernet-ip') {
    const mode = String(driverFields.addressMode || 'symbolic');
    if (mode === 'pccc') {
      const addr = String(driverFields.pcccAddress || '').trim().toUpperCase();
      if ((access === 'write' || access === 'read-write') && (/^I\d*:/i.test(addr) || /^S\d*:/i.test(addr))) {
        access = 'read';
      }
    }
  } else if (device.protocol === 'slmp-tcp') {
    if (access === 'write' || access === 'read-write') {
      let slmpWritable = false;
      if (canWriteSlmp(device)) {
        try {
          slmpRange({ type: typeNorm, driverFields });
          slmpWritable = true;
        } catch {
          slmpWritable = false;
        }
      }
      access = slmpWritable ? 'read-write' : 'read';
    }
  } else if (isOpcUaProtocol(device.protocol)) {
    access = rawAccess === 'read' ? 'read' : 'read-write';
  } else if (device.protocol !== 'raw-tcp') {
    access = 'read';
  }

  const m = {
    id,
    deviceId: device.id,
    tag,
    type: typeNorm,
    scale: scaleNum,
    offset: offsetNum,
    access,
    enabled: true,
    driverFields,
    profilePointId: String(pt.id),
  };
  if (cleanDisplayName) m.displayName = cleanDisplayName;
  if (cleanUnit) m.unit = cleanUnit;
  if ((access === 'write' || access === 'read-write') && ['bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip', 'ethercat', 'slmp-tcp', 'raw-tcp'].includes(device.protocol)) {
    m.writeEnabled = true;
    if (typeNorm !== 'boolean' && typeNorm !== 'string') {
      const defRange = defaultWriteRangeForType(typeNorm);
      const wMin = Number.isFinite(Number(pt.defaults?.writeMin)) && pt.defaults?.writeMin !== null && pt.defaults?.writeMin !== '' ? Number(pt.defaults.writeMin) : defRange.min;
      const wMax = Number.isFinite(Number(pt.defaults?.writeMax)) && pt.defaults?.writeMax !== null && pt.defaults?.writeMax !== '' ? Number(pt.defaults.writeMax) : defRange.max;
      m.writeMin = Math.min(wMin, wMax);
      m.writeMax = Math.max(wMin, wMax);
    }
  }
  return m;
}

function isAiProjectScope(scope) {
  return typeof scope === 'string' && scope.startsWith('ai-proj:');
}

function stripNullableCatalogKeys(device) {
  if (!device || typeof device !== 'object') return device;
  const copy = { ...device };
  for (const key of ['modelId', 'profileId', 'catalogProtocolId']) {
    if (copy[key] === null || copy[key] === '') {
      delete copy[key];
    }
  }
  return copy;
}

function prepareScopedConfigForValidation(rawConfig, { onlyConfigured = false } = {}) {
  if (!rawConfig || typeof rawConfig !== 'object') return rawConfig;
  const rawDevices = Array.isArray(rawConfig.devices) ? rawConfig.devices : [];
  const rawMappings = Array.isArray(rawConfig.mappings) ? rawConfig.mappings : [];
  const filteredDevices = (onlyConfigured
    ? rawDevices.filter(d => typeof d?.protocol === 'string' && d.protocol.trim().length > 0)
    : rawDevices
  ).map(stripNullableCatalogKeys);
  const validDeviceIds = new Set(filteredDevices.map(d => d?.id).filter(Boolean));
  const filteredMappings = onlyConfigured
    ? rawMappings.filter(m => validDeviceIds.has(m?.deviceId))
    : rawMappings;
  return {
    ...rawConfig,
    version: rawConfig.version ?? 1,
    devices: filteredDevices,
    mappings: filteredMappings,
  };
}

export function createMergeCommunicationHandler({
  onAudit = null,
  getScopedCommSettings = null,
  saveScopedCommSettings = null,
  redundancyPolicy = null,
} = {}) {
  const manager = new CommunicationManager({ redundancyPolicy });
  const authConfigCache = new Map();
  const AUTH_CACHE_TTL_MS = 15_000;
  const activeSseCleanup = new Set();

  const loadCommSettings = scope => {
    if (isAiProjectScope(scope) && typeof getScopedCommSettings === 'function') {
      return getScopedCommSettings(scope);
    }
    return getCommSettings(scope);
  };

  const invalidateAuthCache = scope => {
    if (scope) authConfigCache.delete(scope);
    else authConfigCache.clear();
  };

  const getCachedAuthConfig = (scope, fallbackConfig) => {
    const key = scope || 'default';
    const cached = authConfigCache.get(key);
    const now = Date.now();
    if (cached && now - cached.cachedAt < AUTH_CACHE_TTL_MS) {
      return cached.config;
    }
    const saved = loadCommSettings(key).config;
    const prepared = isAiProjectScope(key)
      ? prepareScopedConfigForValidation(saved, { onlyConfigured: true })
      : saved;
    const current = prepared?.devices?.length ? validateRealConfig(prepared) : fallbackConfig;
    authConfigCache.set(key, { config: current, cachedAt: now });
    return current;
  };

  const persistCommSettings = (scope, config) => {
    invalidateAuthCache(scope);
    if (isAiProjectScope(scope) && typeof saveScopedCommSettings === 'function') {
      return saveScopedCommSettings(scope, config);
    }
    return saveCommSettings(scope, config);
  };

  const sendJson = (res, status, payload) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.end(JSON.stringify(payload));
  };

  const assertPlcAccessOwned = (projectId, deviceId, message) => {
    if (!manager.redundancyPolicy?.isEnabled?.()) return;
    if (manager.canPollDevice(projectId, deviceId)) return;
    const owner = manager.redundancyPolicy?.getOwnerForDevice?.(projectId, deviceId);
    const err = new Error(message || 'Operation blocked: this node is not the active owner for this device.');
    err.code = 'REDUNDANCY_WRITE_FENCED';
    err.status = 409;
    if (owner?.ownerNodeId !== undefined) err.ownerNodeId = owner.ownerNodeId;
    if (owner?.ownerBaseUrl !== undefined) err.ownerBaseUrl = owner.ownerBaseUrl;
    throw err;
  };

  async function handle(req, res, pathname, url) {
    if (!pathname.startsWith('/api/communication/')) return false;
    const route = pathname.slice('/api/communication/'.length);

    try {
      // GET endpoints
      if (req.method === 'GET' && route === 'drivers') {
        return sendJson(res, 200, { ok: true, drivers: getSelectableDriverDefinitions() }), true;
      }

      if (req.method === 'GET' && route === 'protocols') {
        return sendJson(res, 200, { ok: true, protocols: getProtocolCatalogList() }), true;
      }

      if (req.method === 'GET' && route === 'ports') {
        const { default: ModbusRTU } = await import('modbus-serial');
        const ports = await ModbusRTU.getPorts();
        return sendJson(res, 200, { ok: true, ports }), true;
      }

      if (req.method === 'GET' && route === 'settings') {
        const scope = url.searchParams.get('scope') || url.searchParams.get('project_id') || 'global';
        let current = loadCommSettings(scope);
        if (scope === 'global' && (!current.config?.devices || current.config.devices.length === 0)) {
          const legacy = getCommSettings('gazipur-01');
          if (legacy.config?.devices?.length) {
            current = saveCommSettings('global', legacy.config);
          }
        }
        return sendJson(res, 200, current), true;
      }

      if (req.method === 'GET' && route === 'status') {
        const id = url.searchParams.get('id');
        const lease = url.searchParams.get('lease');
        const session = manager.get(id);
        manager.touch(session, lease);
        const snap = manager.snapshot(id, session.scope, true);
        return sendJson(res, 200, snap), true;
      }

      if (req.method === 'GET' && route === 'stream') {
        if (activeSseCleanup.size >= 64) {
          return sendJson(res, 503, { ok: false, code: 'SSE_LIMIT_REACHED', error: 'Too many active communication SSE streams.' }), true;
        }
        const id = url.searchParams.get('id');
        const lease = url.searchParams.get('lease') || 'ui';
        const session = manager.get(id);
        manager.touch(session, lease);

        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();

        let closed = false;
        let flushTimer = null;

        const sendSnapshot = () => {
          if (closed || res.writableEnded || res.destroyed) return;
          try {
            const activeSession = manager.sessions.get(id);
            if (!activeSession) {
              res.write(`event: expired\ndata: ${JSON.stringify({ ok: false, error: 'Communication session expired.' })}\n\n`);
              cleanup();
              return;
            }
            manager.touch(activeSession, lease);
            const snap = manager.snapshot(id, activeSession.scope, true);
            res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
          } catch {
            cleanup();
          }
        };

        const onUpdate = ev => {
          if (closed || ev?.sessionId !== id) return;
          if (flushTimer) return;
          flushTimer = setTimeout(() => {
            flushTimer = null;
            sendSnapshot();
          }, 50);
          flushTimer.unref?.();
        };

        const keepAlive = setInterval(() => {
          if (closed || res.writableEnded || res.destroyed) return;
          try {
            const activeSession = manager.sessions.get(id);
            if (!activeSession) {
              cleanup();
              return;
            }
            manager.touch(activeSession, lease);
            res.write(': keepalive\n\n');
          } catch {
            cleanup();
          }
        }, 10_000);
        keepAlive.unref?.();

        const cleanup = () => {
          if (closed) return;
          closed = true;
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          clearInterval(keepAlive);
          manager.events.off('update', onUpdate);
          activeSseCleanup.delete(cleanup);
          if (!res.writableEnded && !res.destroyed) {
            try { res.end(); } catch {}
          }
        };

        activeSseCleanup.add(cleanup);
        manager.events.on('update', onUpdate);
        req.once('close', cleanup);
        res.once('close', cleanup);
        sendSnapshot();
        return true;
      }

      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'Method not allowed.' }), true;
      }

      const body = await readJsonRequest(req);

      if (route === 'settings') {
        const scope = body.scope || body.projectId || 'global';
        let toPersist;
        if (isAiProjectScope(scope)) {
          const rawDevices = Array.isArray(body.config?.devices) ? body.config.devices : [];
          const draftDevices = rawDevices.filter(d => !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0));
          const validated = validateRealConfig(prepareScopedConfigForValidation(body.config, { onlyConfigured: true }));
          const validatedById = new Map(validated.devices.map(d => [d.id, d]));
          const mergedDevices = rawDevices.map(d => (validatedById.has(d.id) ? { ...d, ...validatedById.get(d.id) } : d));
          toPersist = {
            version: 1,
            devices: draftDevices.length ? mergedDevices : validated.devices.map(d => ({ ...(rawDevices.find(r => r.id === d.id) || {}), ...d })),
            mappings: validated.mappings,
          };
        } else {
          toPersist = validateRealConfig(body.config);
        }
        const saved = persistCommSettings(scope, toPersist);
        onAudit?.('COMM_SETTINGS_SAVED', `${scope}: ${toPersist.devices.length} devices, ${toPersist.mappings.length} tags`);
        return sendJson(res, 200, saved), true;
      }

      if (route === 'validate') {
        const validated = validateRealConfig(body.config);
        return sendJson(res, 200, { ok: true, config: validated }), true;
      }

      if (route === 'profile-import') {
        const scope = body.scope || 'global';
        const stored = loadCommSettings(scope).config;
        const config = body.config
          ? validateRealConfig(isAiProjectScope(scope) ? prepareScopedConfigForValidation(body.config, { onlyConfigured: true }) : body.config)
          : (isAiProjectScope(scope) ? prepareScopedConfigForValidation(stored, { onlyConfigured: true }) : stored);
        const device = config.devices.find(d => d.id === body.deviceId);
        if (!device) throw new Error('Save the device first before importing catalog registers.');
        const detail = getCatalogProfileDetail(body.profileId);
        if (!detail) throw new Error('Selected Device Knowledge Catalogue profile not found.');

        const baseMappings = body.replaceDeviceMappings
          ? config.mappings.filter(m => m.deviceId !== device.id)
          : config.mappings;
        const existingTags = new Set(baseMappings.map(m => m.tag));
        const selectedIds = Array.isArray(body.pointIds) && body.pointIds.length ? new Set(body.pointIds.map(Number)) : null;
        const pts = selectedIds ? detail.points.filter(p => selectedIds.has(Number(p.id))) : detail.points;

        const candidates = pts.map((p, idx) => mapCatalogPointToMapping(device, p, existingTags, idx));
        let accepted = [];
        let skipped = 0;
        let firstError = null;
        try {
          validateRealConfig({ version: 1, devices: [device], mappings: candidates });
          accepted = candidates;
        } catch (batchErr) {
          firstError = batchErr.message;
          for (const cand of candidates) {
            try {
              validateRealConfig({ version: 1, devices: [device], mappings: [cand] });
              accepted.push(cand);
            } catch (ptErr) {
              skipped++;
              if (!firstError) firstError = ptErr.message;
            }
          }
          if (!accepted.length && candidates.length) {
            throw new Error(`Could not import profile registers for ${device.protocol}: ${firstError}`);
          }
        }

        const nextConfig = validateRealConfig({
          ...config,
          mappings: [...baseMappings, ...accepted],
        });
        let configToSave = nextConfig;
        if (isAiProjectScope(scope) && Array.isArray(stored?.devices)) {
          const draftDevices = stored.devices.filter(d => !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0));
          if (draftDevices.length) {
            configToSave = {
              ...nextConfig,
              devices: [...nextConfig.devices, ...draftDevices],
            };
          }
        }
        const saved = persistCommSettings(scope, configToSave);
        onAudit?.('COMM_CATALOG_IMPORT', `${device.name}: ${accepted.length} registers loaded from profile #${body.profileId}${skipped ? ` (${skipped} skipped)` : ''}`);
        return sendJson(res, 200, { ok: true, added: accepted.length, skipped, ...saved }), true;
      }

      if (route === 'configure') {
        const scope = body.scope || body.projectId || 'default';
        const rawConfig = body.config || loadCommSettings(scope).config;
        const effectiveConfig = isAiProjectScope(scope)
          ? prepareScopedConfigForValidation(rawConfig, { onlyConfigured: true })
          : rawConfig;
        const validated = validateRealConfig(effectiveConfig);
        const frame = manager.configure(validated, body.lease || 'ui', scope, scope);
        return sendJson(res, 200, frame), true;
      }

      if (route === 'release') {
        if (body.sessionId && manager.sessions.has(body.sessionId)) {
          manager.release(body.sessionId, body.lease || 'ui');
        }
        return sendJson(res, 200, { ok: true }), true;
      }

      if (route === 'diagnose') {
        const scope = body.scope || body.projectId || 'default';
        const rawConfig = body.config || loadCommSettings(scope).config;
        const config = validateRealConfig(
          isAiProjectScope(scope) ? prepareScopedConfigForValidation(rawConfig, { onlyConfigured: true }) : rawConfig,
        );
        const device = config.devices.find(d => d.id === body.deviceId);
        if (!device) throw new Error('Save the device configuration first.');
        const diagAction = body.test || body.action;
        const diagProjectId = body.projectId || body.scope || '';
        const touchesPlc =
          diagAction === 'read' ||
          (isSerialModbus(device.protocol) && ['ping', 'port'].includes(diagAction));
        if (touchesPlc) {
          assertPlcAccessOwned(
            diagProjectId,
            device.id,
            'Diagnostic read/serial probe blocked: this node is not the active owner for this device.',
          );
        }
        if (isSerialModbus(device.protocol) && ['port', 'ping'].includes(body.test)) {
          return sendJson(res, 200, await testSerial(device, config.mappings, body.test)), true;
        }
        const result =
          body.test === 'ping' ? await pingDevice(validateDevice(device)) :
          body.test === 'port' ? await testPort(device) :
          body.test === 'read' ? await readTest(config, body.mappingId) :
          null;
        if (!result) throw new Error('Unknown diagnostic test.');
        return sendJson(res, 200, result), true;
      }

      if (route === 'opc-ua/browse') {
        if (!isOpcUaProtocol(body.device?.protocol)) throw new Error('Select an OPC UA device.');
        const { devices: [device] } = validateRealConfig({ version: 1, devices: [body.device], mappings: [] });
        assertPlcAccessOwned(
          body.projectId || body.scope || '',
          device.id || body.deviceId || '',
          'OPC UA browse blocked: this node is not the active owner for this device.',
        );
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        let driver;
        try {
          driver = await openDriver(device, [], () => {}, controller.signal);
          const browsed = await driver.browse();
          return sendJson(res, 200, { ok: true, ...browsed }), true;
        } finally {
          await driver?.close();
        }
      }

      if (route === 'dnp3/browse' || route === 'ethernet-ip/browse') {
        const expected = route === 'dnp3/browse' ? ['dnp3-tcp', 'dnp3-serial'] : ['ethernet-ip'];
        if (!expected.includes(body.device?.protocol)) {
          throw new Error(route === 'dnp3/browse' ? 'Select a DNP3 device.' : 'Select an EtherNet/IP device.');
        }
        const { devices: [device] } = validateRealConfig({ version: 1, devices: [body.device], mappings: [] });
        assertPlcAccessOwned(
          body.projectId || body.scope || '',
          device.id || body.deviceId || '',
          `${route} blocked: this node is not the active owner for this device.`,
        );
        const controller = new AbortController();
        const onClose = () => controller.abort();
        res.once('close', onClose);
        let driver;
        try {
          driver = await openDriver(device, [], () => {}, controller.signal);
          const browsed = await driver.browse({ signal: controller.signal });
          return sendJson(res, 200, { ok: true, ...browsed }), true;
        } finally {
          res.off('close', onClose);
          await driver?.close();
        }
      }

      if (route === 'ethercat/discover') {
        assertPlcAccessOwned(
          body.projectId || body.scope || '',
          body.deviceId || body.device?.id || '',
          'EtherCAT discovery blocked: this node is not the active owner for this device.',
        );
        const validateU32 = (v, name) => {
          if (v === undefined || v === null || v === '') return undefined;
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0 || n > 0xFFFFFFFF) {
            const err = new Error(`Invalid EtherCAT ${name}: must be an integer between 0 and 4294967295.`);
            err.status = 400;
            throw err;
          }
          return n;
        };
        const safeDiscoverBody = {
          ...body,
          ...(body.position !== undefined ? { position: validateU32(body.position, 'position') } : {}),
          ...(body.vendorId !== undefined ? { vendorId: validateU32(body.vendorId, 'vendorId') } : {}),
          ...(body.productCode !== undefined ? { productCode: validateU32(body.productCode, 'productCode') } : {}),
          ...(body.revision !== undefined ? { revision: validateU32(body.revision, 'revision') } : {}),
        };
        if (safeDiscoverBody.interface !== undefined && typeof safeDiscoverBody.interface === 'string') {
          if (!/^[A-Za-z0-9._:\\/{}\- ]{1,128}$/.test(safeDiscoverBody.interface.trim())) {
            const err = new Error('Invalid EtherCAT network interface name.');
            err.status = 400;
            throw err;
          }
        }
        const { discoverEthercat } = await import('./communication/ethercatDriver.mjs');
        const result = await discoverEthercat(safeDiscoverBody);
        return sendJson(res, 200, { ok: true, ...result }), true;
      }

      // Session-bound connect / disconnect / real read-write operations
      const session = manager.get(body.sessionId);
      manager.touch(session, body.lease || 'ui');

      if (route === 'connect') {
        manager.connect(body.sessionId, body.deviceId, { browseUnmapped: true });
        onAudit?.('COMM_CONNECT', `device=${body.deviceId}`);
        return sendJson(res, 200, manager.snapshot(body.sessionId, session.scope, true)), true;
      }

      if (route === 'disconnect') {
        await manager.disconnect(body.sessionId, body.deviceId);
        onAudit?.('COMM_DISCONNECT', `device=${body.deviceId || 'ALL'}`);
        return sendJson(res, 200, manager.snapshot(body.sessionId, session.scope, true)), true;
      }

      if (route === 'mqtt-publish') {
        validateMqttPublish(body.topic, body.message);
        const mqttAuthorize = async (device) => {
          const authScope = session.scope || 'default';
          const current = getCachedAuthConfig(authScope, session.config);
          const storedDevice = (current.devices || []).find((d) => d?.id === device?.id);
          if (!storedDevice || storedDevice.enabled === false) {
            const err = new Error('MQTT publish denied: device is not enabled in saved project configuration.');
            err.status = 403;
            throw err;
          }
        };
        await manager.publishMqtt(body.sessionId, body.deviceId, body.topic, body.message, body.writeToken, mqttAuthorize);
        onAudit?.('COMM_MQTT_PUBLISH', `${body.deviceId} → ${body.topic}`);
        return sendJson(res, 200, { ok: true, snapshot: manager.snapshot(body.sessionId, session.scope, true) }), true;
      }

      if (route === 's7-write') {
        const result = await manager.writeS7(body.sessionId, body.mappingId, body.value, body.writeToken);
        onAudit?.('COMM_S7_WRITE', `${body.mappingId} = ${body.value} (verified=${result.verified})`);
        return sendJson(res, 200, { ...result, snapshot: manager.snapshot(body.sessionId, session.scope, true) }), true;
      }

      if (['modbus-write', 'bacnet-write', 'dnp3-tcp-write', 'dnp3-serial-write', 'ethernet-ip-write', 'raw-tcp-write', 'opc-ua-write', 'ethercat-write', 'slmp-write'].includes(route)) {
        const kind =
          route === 'ethercat-write' ? 'ethercat' :
          route === 'slmp-write' ? 'slmp-tcp' :
          route === 'opc-ua-write' ? 'opc-ua' :
          route === 'raw-tcp-write' ? 'raw-tcp' :
          route === 'bacnet-write' ? 'bacnet-mstp' :
          route === 'dnp3-tcp-write' ? 'dnp3-tcp' :
          route === 'dnp3-serial-write' ? 'dnp3-serial' :
          route === 'ethernet-ip-write' ? 'ethernet-ip' : 'modbus';

        if (body.confirmed !== true) {
          throw new Error(`Confirm this ${kind.toUpperCase()} write (confirmed: true) before executing.`);
        }

        const discovered =
          kind === 'opc-ua' || (['bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip'].includes(kind) && (body.nodeId !== undefined || body.deviceId !== undefined))
            ? { nodeId: body.nodeId, deviceId: body.deviceId }
            : undefined;

        const authorize = async (device, mapping) => {
          const authScope = session.scope || 'default';
          const current = getCachedAuthConfig(authScope, session.config);
          const storedDevice = current.devices.find(d => d.id === device.id) || device;
          const storedMapping = current.mappings.find(m => m.id === mapping.id && m.deviceId === device.id) || mapping;
          if (kind === 'modbus') {
            if (!modbusWriteAllowed(current, storedDevice, storedMapping)) {
              throw new Error('Modbus write not enabled on this tag mapping.');
            }
          } else if (kind === 'slmp-tcp') {
            if (!slmpWriteAllowed(current, storedDevice, storedMapping)) {
              throw new Error('SLMP write not enabled on this tag mapping.');
            }
          } else if (['bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip', 'ethercat', 'raw-tcp'].includes(kind)) {
            if (!discovered && (!storedMapping.writeEnabled || storedMapping.enabled === false)) {
              throw new Error(`${kind.toUpperCase()} write not enabled on this tag mapping.`);
            }
          }
        };

        const result = await manager.writeConfirmed(
          kind,
          body.sessionId,
          body.mappingId,
          body.value,
          body.writeToken,
          authorize,
          discovered,
          body.priority
        );
        onAudit?.('COMM_WRITE', `${kind}:${body.mappingId || discovered?.nodeId} = ${JSON.stringify(body.value)}`);
        return sendJson(res, 200, { ...result, snapshot: manager.snapshot(body.sessionId, session.scope, true) }), true;
      }

      return sendJson(res, 404, { ok: false, error: `Unknown communication route: ${route}` }), true;
    } catch (error) {
      if (!res.destroyed) {
        const isFenced = error?.code === 'REDUNDANCY_WRITE_FENCED';
        const status = isFenced ? 409 : (error.status >= 400 && error.status <= 599 ? error.status : 400);
        const errPayload = { ok: false, error: String(error.message ?? error).slice(0, 500) };
        if (error.code) errPayload.code = error.code;
        if (isFenced) {
          errPayload.ownerNodeId = error.ownerNodeId ?? null;
          errPayload.ownerBaseUrl = error.ownerBaseUrl ?? null;
        }
        if (error.tagLimit !== undefined) errPayload.tagLimit = error.tagLimit;
        if (error.otherDevicesTags !== undefined) errPayload.otherDevicesTags = error.otherDevicesTags;
        if (error.attempted !== undefined) errPayload.attempted = error.attempted;
        if (error.remaining !== undefined) errPayload.remaining = error.remaining;
        sendJson(res, status, errPayload);
      }
      return true;
    }
  }

  return {
    handle,
    manager,
    setRedundancyPolicy: policy => manager.setRedundancyPolicy(policy),
    close: () => {
      for (const cleanup of [...activeSseCleanup]) cleanup();
      manager.close();
    },
  };
}
