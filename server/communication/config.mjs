import {mqttTopicFilter} from './mqttTelemetry.mjs';
import { isIP } from 'node:net';
import {getDriverDefinition, pluginConnection, pluginMapping} from './pluginRegistry.mjs';
import { s7Types } from './s7Values.mjs';
import {rawFraming, rawPoint} from './rawTcpProfile.mjs';
import {canWriteSlmp,slmpRange} from './slmpWrite.mjs';

const protocols = ['modbus-tcp', 'modbus-rtu', 'tcp-json', 'mqtt', 'siemens-s7', 'generated'];
const types = ['boolean', 'uint16', 'int16', 'uint32', 'int32', 'float32', 'number', 'string'];
const modbusTypes = [...types, 'float64'];
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
export function safeName(value, label, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value) || value.split('.').some(x => forbidden.has(x))) throw new Error(`Invalid ${label}.`);
  return value.trim();
}
export function hostName(value) {
  const host = String(value ?? '').trim();
  if (!isIP(host) && !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw new Error('Enter a valid device IP address or hostname, without a URL or port.');
  return host;
}
function integer(value, fallback, low, high, name) {
  if(value===null||value===''||typeof value==='boolean')throw new Error(`${name} is required.`);
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < low || n > high) throw new Error(`${name} must be an integer from ${low} to ${high}.`);
  return n;
}
function choice(value, options, fallback, label) {
  const result = value ?? fallback;
  if (!options.includes(result)) throw new Error(`Invalid ${label}.`);
  return result;
}
export function validateDevice(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Device settings are required.');
  const plugin = getDriverDefinition(raw.protocol, raw.protocolVersion)?.manifest;
  const protocol = plugin ? plugin.protocolId : choice(raw.protocol, protocols, 'modbus-tcp', 'protocol');
  if (plugin) {
    const params = pluginConnection(plugin, raw);
    if (protocol === 'raw-tcp') rawFraming(params.driverConfig);
    if (protocol === 'bacnet-mstp') {
      if (params.driverConfig.localMac===params.driverConfig.targetMac) throw new Error('Local and target MS/TP MAC addresses must differ.');
      if ((raw.parity??'none')!=='none'||Number(raw.dataBits??8)!==8||Number(raw.stopBits??1)!==1) throw new Error('BACnet MS/TP uses 8 data bits, no parity and one stop bit.');
    }
    if (protocol === 'dnp3-tcp' || protocol === 'dnp3-serial') {
      if (params.driverConfig.masterAddress===params.driverConfig.outstationAddress) throw new Error('DNP3 master and outstation addresses must differ.');
      if (protocol === 'dnp3-serial' && Number(params.connection.dataBits??raw.dataBits??8)!==8) throw new Error('DNP3 Serial requires 8 data bits.');
    }
    raw = {...raw, ...params.connection, driverConfig:params.driverConfig};
  }
  const device = { id: safeName(raw.id, 'device ID', 80), name: safeName(raw.name, 'device name', 80), protocol,
    pollMs: integer(raw.pollMs, 1000, 100, 60000, 'Polling interval'), timeoutMs: integer(raw.timeoutMs, 3000, 250, 30000, 'Timeout'),
    staleMs: integer(raw.staleMs, 10000, 1000, 3600000, 'Stale timeout') };
  for (const key of ['modelId','profileId','catalogProtocolId']) {
    if (raw[key]!==undefined && raw[key]!==null && String(raw[key]).trim()!=='') {
      const val = String(raw[key]).trim();
      if (!/^[1-9]\d{0,18}$/.test(val)) throw new Error('Invalid catalog identifier: '+key);
      device[key]=val;
    }
  }
  if (raw.connectionId!==undefined) device.connectionId=safeName(raw.connectionId,'connection ID',80);
  if (raw.protocolVersion!==undefined) {
    if (typeof raw.protocolVersion!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(raw.protocolVersion)) throw new Error('Invalid protocol package version.');
    device.protocolVersion=raw.protocolVersion;
  }
  if (protocol === 'raw-tcp' && raw.rawListenAddress !== undefined) {
    if (isIP(raw.rawListenAddress)!==4 || raw.rawListenAddress==='0.0.0.0' || isIP(raw.host)!==4)
      throw new Error('Enter the PC interface IPv4 address and the sending device IPv4 address.');
    if (raw.driverConfig.mode!=='receive') throw new Error('Incoming connections use receive mode.');
    device.rawListenAddress=raw.rawListenAddress;
  }
  if (plugin) device.driverConfig = raw.driverConfig;
  if (protocol === 'modbus-rtu' || plugin?.transport === 'serial') {
    const serialPath = String(raw.serialPath ?? '').trim();
    if (!/^(?:COM[1-9]\d{0,3}|\/dev\/[a-zA-Z0-9_./-]+)$/i.test(serialPath) || serialPath.includes('..')) throw new Error('Enter a COM port such as COM3, or a /dev/ serial port.');
    Object.assign(device, { serialPath, baudRate: integer(raw.baudRate, 9600, 300, 921600, 'Baud rate'),
      parity: choice(raw.parity, ['none', 'even', 'odd'], 'none', 'parity'), dataBits: choice(Number(raw.dataBits ?? 8), [7, 8], 8, 'data bits'), stopBits: choice(Number(raw.stopBits ?? 1), [1, 2], 1, 'stop bits') });
  } else if (protocol !== 'generated' && protocol !== 'ethercat') Object.assign(device, { host: hostName(raw.host), port: integer(raw.port, protocol === 'siemens-s7' ? 102 : protocol === 'modbus-tcp' ? 502 : protocol === 'mqtt' ? 1883 : 9000, 1, 65535, 'Port') });
  if (protocol === 'siemens-s7') {
    device.rack = integer(raw.rack, 0, 0, 7, 'S7 rack');
    device.slot = integer(raw.slot, 1, 0, 31, 'S7 slot');
  }
  if (protocol==='modbus-ascii') device.unitId=raw.unitId;
  if (!plugin && protocol.startsWith('modbus')) device.unitId = integer(raw.unitId, 1, protocol === 'modbus-rtu' ? 1 : 0, protocol === 'modbus-rtu' ? 247 : 255, 'Unit ID');
  if (protocol === 'mqtt') {
    if(raw.topic!==undefined&&raw.topic!=='')device.topic=mqttTopicFilter(raw.topic);
    device.qos=integer(raw.qos,1,0,2,'Subscription QoS');
    device.tls = raw.transport===undefined ? raw.tls===true :
      choice(raw.transport,['mqtt://','mqtt:// (TCP)','mqtts://','mqtts:// (TLS)'],undefined,'MQTT transport').startsWith('mqtts://');
    device.username = String(raw.username ?? '').slice(0, 160);
    device.passwordEnv = String(raw.passwordEnv ?? '').trim();
    if (device.passwordEnv && !/^NGX_MQTT_[A-Z0-9_]{1,80}$/.test(device.passwordEnv)) throw new Error('Password variable must begin NGX_MQTT_ and use uppercase letters, digits or underscores.');
  }
  return device;
}
export function validateConfig(raw) {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.devices) || !Array.isArray(raw.mappings)) throw new Error('Invalid communication configuration.');
  const devices = raw.devices.map(validateDevice), ids = new Set();
  for (const device of devices) { if (ids.has(device.id)) throw new Error('Device IDs must be unique.'); ids.add(device.id); }
  const seen = new Set(), mappingIds = new Set();
  const mappings = raw.mappings.map(raw => {
    const device = devices.find(x => x.id === raw.deviceId);
    if (!device) throw new Error('Tag mapping refers to an unknown device.');
    const tag = safeName(raw.tag, 'tag name'), id = safeName(raw.id, 'mapping ID', 80);
    if (seen.has(tag) || mappingIds.has(id)) throw new Error(`Duplicate tag or mapping ID: ${tag}.`);
    seen.add(tag); mappingIds.add(id);
    const type = choice(raw.type, device.protocol.startsWith('modbus') ? modbusTypes : types, 'uint16', 'data type');
    if(raw.scale===null||raw.offset===null||raw.scale===''||raw.offset==='')throw new Error('Enter a numeric scale and offset.');
    const mapping = { id, deviceId: device.id, tag, type, scale: Number(raw.scale ?? 1), offset: Number(raw.offset ?? 0) };
    if (![mapping.scale, mapping.offset].every(Number.isFinite) || mapping.scale === 0) throw new Error('Scale must be finite and nonzero; offset must be finite.');
    const plugin = getDriverDefinition(device.protocol, device.protocolVersion)?.manifest;
    const ascii = device.protocol === 'modbus-ascii';
    if (ascii) {
      // The Modbus editor stores coordinates on the tag. Schema-based callers use driverFields.
      const fields = {...raw.driverFields};
      for (const key of ['area','address','byteOrder']) {
        if (raw[key] === undefined) continue;
        if (fields[key] !== undefined && String(fields[key]) !== String(raw[key])) throw new Error('Conflicting Modbus ASCII mapping field: '+key);
        fields[key] = raw[key];
      }
      raw = {...raw,...pluginMapping(plugin,{driverFields:fields})};
    }
    if (plugin && !ascii) {
      if (!plugin.dataTypes.includes(type)) throw new Error('Data type is not supported by this driver: ' + type);
      mapping.driverFields = pluginMapping(plugin, raw);
      if (device.protocol === 'raw-tcp' && raw.access !== 'write') rawPoint(device.driverConfig, mapping);
    } else if (device.protocol.startsWith('modbus')) {
      mapping.area = choice(raw.area, ['holding', 'input', 'coil', 'discrete'], 'holding', 'register area');
      mapping.address = integer(raw.address, 0, 0, 65535, 'Zero-based address');
      mapping.byteOrder = choice(raw.byteOrder, ['ABCD', 'CDAB', 'BADC', 'DCBA'], 'ABCD', 'byte order');
      if (['number', 'string'].includes(type)) throw new Error('Modbus requires a fixed register type, for example UInt16 or Float32.');
      if (['coil', 'discrete'].includes(mapping.area) && type !== 'boolean') throw new Error('Coils and discrete inputs require Boolean type.');
      if (mapping.address + registerCount(mapping) > 65536) throw new Error('Register range exceeds address 65535.');
      const defaultWrite=ascii && (mapping.area==='coil' || mapping.area==='holding' && type!=='boolean');
      if (ascii && raw.access===undefined) mapping.access=defaultWrite?'read-write':'read';
      if (raw.access !== undefined) mapping.access = choice(raw.access, ['read', 'write', 'read-write'], 'read', 'mapping access');
      const writable = mapping.access === 'write' || mapping.access === 'read-write';
      if (writable) {
        if (type === 'float64' && !ascii) throw new Error('Float64 Modbus registers support read access only.');
        const functions = mapping.area === 'coil' ? [5, 15] : mapping.area === 'holding' && type !== 'boolean' ? (registerCount(mapping) === 1 ? [6, 16] : [16]) : [];
        const code=ascii && raw.writeFunctionCode===undefined?functions[0]:raw.writeFunctionCode;
        if (!functions.includes(code)) throw new Error('Supply a write function code matching the Modbus area and data width.');
        mapping.writeFunctionCode = code;
        for (const key of ['writeMin', 'writeMax']) {
          if (raw[key] === undefined) continue;
          if (!Number.isFinite(raw[key])) throw new Error('Modbus write limits must be finite engineering values.');
          mapping[key] = raw[key];
        }
        if (mapping.writeMin > mapping.writeMax) throw new Error('Minimum write limit exceeds maximum.');
        if (raw.writeEnabled !== undefined && typeof raw.writeEnabled !== 'boolean') throw new Error('Invalid Modbus write enable flag.');
        // Older projects stored a separate per-tag opt-in. Access now determines write capability.
        mapping.writeEnabled = true;
      } else if (raw.writeEnabled === true || raw.writeFunctionCode !== undefined) {
        throw new Error('A read-only Modbus point cannot have a write action.');
      }
    } else if(device.protocol === 'generated') {
      const g=raw.generator??{};
      const mode=choice(g.mode,['fixed','ramp','random','toggle'],'fixed','generator mode');
      const value=g.value??(type==='boolean'?false:type==='string'?'Test':0);
      const min=Number(g.min??0),max=Number(g.max??100),step=Number(g.step??10);
      if(!['number','boolean','string'].includes(type))throw new Error('Generated tags use Number, Boolean or String.');
      if(typeof value!==type || (type==='number'&&!Number.isFinite(value)))throw new Error('Generated fixed value must match tag type.');
      if(![min,max,step].every(Number.isFinite)||max<=min||step<=0)throw new Error('Use finite min < max and step > 0.');
      if(mode==='toggle'&&type!=='boolean'||['ramp','random'].includes(mode)&&type!=='number')throw new Error('Generator mode does not match tag type.');
      mapping.generator={mode,value,min,max,step};
    } else if (device.protocol === 'siemens-s7') {
      if (!Object.hasOwn(s7Types, type)) throw new Error('Siemens S7 requires BOOL, INT, WORD, DINT, DWORD or REAL.');
      if(raw.access==='read-write'){
        for(const key of ['writeMin','writeMax']){
          if(raw[key]===undefined)continue;
          if(!Number.isFinite(raw[key]))throw new Error('S7 write limits must be finite.');
          mapping[key]=raw[key];
        }
        if(mapping.writeMin>mapping.writeMax)throw new Error('Minimum S7 write limit exceeds maximum.');
      }
      const area = choice(raw.s7Area, ['DB', 'I', 'Q', 'M'], 'DB', 'S7 memory area');
      if (area === 'DB') mapping.dbNumber = integer(raw.dbNumber, 1, 1, 65535, 'Data block number');
      else mapping.s7Area = area;
      if (area === 'I') {
        if (raw.access !== undefined && raw.access !== 'read') throw new Error('S7 input mappings are read-only.');
        mapping.access = 'read';
      }
      mapping.byteOffset = integer(raw.byteOffset, 0, 0, 65535, 'S7 byte offset');
      if (type === 'boolean') mapping.bitOffset = integer(raw.bitOffset, 0, 0, 7, 'S7 bit offset');
      if (mapping.byteOffset + s7Types[type].bytes > 65536) throw new Error('S7 value extends past byte 65535.');
    } else {
      mapping.path = device.protocol==='mqtt' && raw.pathFormat==='pointer'?String(raw.path??''):String(raw.path ?? '').trim();
      if (mapping.path && (mapping.path.length > 160 || mapping.path.split('.').some(x => forbidden.has(x)))) throw new Error('Invalid value key / JSON path.');
      if (device.protocol === 'tcp-json' && !mapping.path) throw new Error('TCP JSON tags need a value key / JSON path.');
      if (device.protocol === 'mqtt') {
        if(raw.pathFormat==='pointer'){
          if(mapping.path && (!mapping.path.startsWith('/') || /~(?![01])/.test(mapping.path)))throw new Error('Invalid MQTT JSON Pointer.');
          mapping.pathFormat='pointer';
        }
        mapping.topic = safeName(raw.topic, 'MQTT topic', 512);
        if (/[+#]/.test(mapping.topic)) throw new Error('Use an exact MQTT topic for each tag; wildcard topics are not supported.');
      }
    }
    if(raw.enabled!==undefined) mapping.enabled=choice(raw.enabled,[true,false],true,'mapping enabled flag');
    if(device.protocol==='bacnet-mstp') {
      mapping.access=choice(raw.access,['read','write','read-write'],'read','mapping access');
      if(mapping.access!=='read') {
        if(raw.bacnetWriteMode!==undefined) mapping.bacnetWriteMode=choice(raw.bacnetWriteMode,['plain','priority'],'priority','BACnet write mode');
        if(mapping.driverFields.propertyId!==85 || mapping.bacnetWriteMode!=='plain' && mapping.driverFields.priority===6) throw new Error('Choose a commandable Present_Value and a permitted BACnet priority.');
        mapping.writeEnabled=true;
        for (const key of ['writeMin','writeMax']) {
          if(raw[key]===undefined)continue;
          if(!Number.isFinite(raw[key]))throw new Error('BACnet engineering limits must be finite.');
          mapping[key]=raw[key];
        }
        if(mapping.writeMin>mapping.writeMax)throw new Error('Minimum write limit exceeds maximum.');
      }
    } else if(device.protocol==='raw-tcp' && raw.access!==undefined) {
      mapping.access=choice(raw.access,['read','write','read-write'],'read','mapping access');
      if(mapping.access!=='read' && raw.streamWrite){
        mapping.streamWrite={groupId:safeName(raw.streamWrite.groupId,'command frame group',80),
          frameBytes:integer(raw.streamWrite.frameBytes,null,1,65536,'Command frame size')};
        for(const key of ['writeMin','writeMax'])if(raw[key]!==undefined){
          if(!Number.isFinite(raw[key]))throw new Error('Invalid Raw TCP write limit.');
          mapping[key]=raw[key];
        }
        if(mapping.writeMin>mapping.writeMax)throw new Error('Minimum write limit exceeds maximum.');
        mapping.writeEnabled=device.driverConfig.mode==='receive' && plugin.operations.includes('confirmed-write');
      }
    } else if(device.protocol==='ethercat') {
      const f=mapping.driverFields;
      mapping.access=choice(raw.access,['read','write','read-write'],'read','EtherCAT tag access');
      if(f.area==='input'&&mapping.access!=='read'||f.area==='output'&&mapping.access!=='write') throw new Error('PDO inputs are readable and PDO outputs are write-only. Use a feedback input for output readback.');
      if(f.area!=='sdo'&&mapping.type==='string') throw new Error('Use a scalar type for a PDO field.');
      if(f.wireType && ({BOOL:'boolean',INT8:'int16',UINT8:'uint16',INT16:'int16',UINT16:'uint16',INT32:'int32',UINT32:'uint32',REAL32:'float32',STRING:'string'})[f.wireType]!==type) throw new Error('EtherCAT wire type and project tag type differ.');
      if((f.area==='sdo' && f.index===undefined) || (f.area!=='sdo' && f.bitOffset===undefined)) throw new Error('Enter the SDO index or the PDO bit offset.');
      mapping.writeEnabled=mapping.access!=='read';
    } else if(device.protocol==='dnp3-tcp' || device.protocol==='dnp3-serial') {
      const grp = String(mapping.driverFields.pointGroup || '').toUpperCase();
      mapping.access = choice(raw.access, ['read', 'write', 'read-write'], 'read', 'DNP3 mapping access');
      if (mapping.access !== 'read') {
        if (grp !== 'BO' && grp !== 'AO') throw new Error('Only DNP3 Binary Output (BO) and Analog Output (AO) points are writable.');
        mapping.writeEnabled = true;
        for (const key of ['writeMin', 'writeMax']) {
          if (raw[key] === undefined) continue;
          if (!Number.isFinite(raw[key])) throw new Error('DNP3 engineering limits must be finite.');
          mapping[key] = raw[key];
        }
        if (mapping.writeMin > mapping.writeMax) throw new Error('Minimum write limit exceeds maximum.');
      }
    } else if(device.protocol==='ethernet-ip') {
      const f = mapping.driverFields;
      const mode = String(f.addressMode || 'symbolic');
      if (mode === 'symbolic' && (!f.tagName || !String(f.tagName).trim())) throw new Error('Enter an EtherNet/IP symbolic tag name.');
      if (mode === 'pccc') {
        const addr = String(f.pcccAddress || '').trim().toUpperCase();
        if (!addr) throw new Error('Enter a PCCC data table address (for example N7:0, F8:0, B3:0/0).');
        if ((raw.access === 'write' || raw.access === 'read-write') && (/^I\d*:/i.test(addr) || /^S\d*:/i.test(addr))) {
          throw new Error('PCCC Input (I:) and Status (S:) addresses are read-only.');
        }
      }
      if (mode === 'cip' && (!Number.isInteger(f.cipClass) || !Number.isInteger(f.cipInstance) || !Number.isInteger(f.cipAttribute))) {
        throw new Error('Enter CIP Class, Instance, and Attribute IDs for explicit CIP addressing.');
      }
      mapping.access = choice(raw.access, ['read', 'write', 'read-write'], 'read', 'EtherNet/IP mapping access');
      if (mapping.access !== 'read') {
        mapping.writeEnabled = true;
        for (const key of ['writeMin', 'writeMax']) {
          if (raw[key] === undefined) continue;
          if (!Number.isFinite(raw[key])) throw new Error('EtherNet/IP engineering limits must be finite.');
          mapping[key] = raw[key];
        }
        if (mapping.writeMin > mapping.writeMax) throw new Error('Minimum write limit exceeds maximum.');
      }
    } else if(device.protocol==='slmp-tcp' && raw.access==='read-write' && canWriteSlmp(device)) {
      slmpRange(mapping);
      mapping.access='read-write';
      mapping.writeEnabled=true;
      for(const key of ['writeMin','writeMax']){
        if(raw[key]===undefined)continue;
        if(!Number.isFinite(raw[key]))throw new Error('SLMP engineering limits must be finite.');
        mapping[key]=raw[key];
      }
      if(mapping.writeMin>mapping.writeMax)throw new Error('Minimum write limit exceeds maximum.');
    } else if(raw.access!==undefined && ((plugin && !ascii) || !device.protocol.startsWith('modbus'))) mapping.access=choice(raw.access,['siemens-s7','opc-ua','opc-ua-native'].includes(device.protocol)?['read','read-write']:['read'],'read','mapping access');
    if (raw.displayName!==undefined) mapping.displayName=safeName(raw.displayName,'tag display name');
    if (raw.unit!==undefined) mapping.unit=safeName(raw.unit,'unit',80);
    if (raw.profilePointId!==undefined) {
      if (!/^[1-9]\d{0,18}$/.test(String(raw.profilePointId))) throw new Error('Invalid profile point ID.');
      mapping.profilePointId=String(raw.profilePointId);
    }
    return mapping;
  });
  return { version: 1, devices, mappings };
}
export function registerCount(mapping) {
  if (mapping.type === 'float64') return 4;
  return ['uint32', 'int32', 'float32'].includes(mapping.type) ? 2 : 1;
}
export function valueAt(payload, key) {
  if (!key) return payload;
  if (payload && Object.hasOwn(payload, key)) return payload[key];
  return key.split('.').reduce((value, part) => value && typeof value === 'object' && Object.hasOwn(value, part) ? value[part] : undefined, payload);
}
export function convertValue(raw, mapping) {
  if (mapping.type === 'string') { if (typeof raw !== 'string') throw new Error('Expected a string value.'); return raw.slice(0, 4096); }
  if (mapping.type === 'boolean') {
    if ([true, 1, 'true', '1'].includes(raw)) return true;
    if ([false, 0, 'false', '0'].includes(raw)) return false;
    throw new Error('Expected a Boolean value.');
  }
  if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) throw new Error('Expected a numeric value.');
  const value = Number(raw) * mapping.scale + mapping.offset;
  if (!Number.isFinite(value)) throw new Error('Device returned an invalid numeric value.');
  return value;
}
export function decodeRegisters(values, mapping) {
  if (['coil', 'discrete'].includes(mapping.area)) return convertValue(values[0], mapping);
  const count = registerCount(mapping);
  if (values.length < count) throw new Error('Incomplete Modbus register value.');
  const words = values.slice(0, count);
  if (mapping.byteOrder === 'CDAB' || mapping.byteOrder === 'DCBA') words.reverse();
  const bytes = Buffer.alloc(count * 2);
  words.forEach((n, i) => bytes.writeUInt16BE(n, i * 2));
  if (mapping.byteOrder === 'BADC' || mapping.byteOrder === 'DCBA') bytes.swap16();
  if (mapping.type === 'float64') return convertValue(bytes.readDoubleBE(), mapping);
  const value = mapping.type === 'float32' ? bytes.readFloatBE() : mapping.type === 'int32' ? bytes.readInt32BE() : mapping.type === 'uint32' ? bytes.readUInt32BE() : mapping.type === 'int16' ? bytes.readInt16BE() : bytes.readUInt16BE();
  return convertValue(value, mapping);
}
