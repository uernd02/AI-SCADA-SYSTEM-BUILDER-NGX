import {driverFormat,pluginDetails} from './pluginManifest.mjs';
import {access} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {nativeOpcUa, nativeOpcUaId} from '../communication/nativeOpcUa.mjs';
const drivers={
  [nativeOpcUaId]:{code:'OPC_UA_NATIVE',family:'OPC_UA',required:['host','port'],
    files:['nativeOpcUa.mjs','opcUaDriver.mjs','opcUaSession.mjs','opcUaDiscovery.mjs','opcUaNodeId.mjs'],dependencies:['node-opcua']},
  "modbus-tcp": {
    "code": "MODBUS_TCP",
    "family": "MODBUS",
    "required": [
      "host",
      "port",
      "unitId"
    ],
    "files": [
      "drivers.mjs",
      "config.mjs"
    ],
    "dependencies": [
      "modbus-serial"
    ]
  },
  "modbus-rtu": {
    "code": "MODBUS_RTU",
    "family": "MODBUS",
    "required": [
      "serialPath",
      "baudRate",
      "parity",
      "dataBits",
      "stopBits",
      "unitId"
    ],
    "files": [
      "drivers.mjs",
      "serialBus.mjs",
      "config.mjs"
    ],
    "dependencies": [
      "modbus-serial"
    ]
  },
  "siemens-s7": {
    "code": "SIEMENS_S7",
    "family": "S7",
    "required": [
      "host",
      "port",
      "rack",
      "slot"
    ],
    "files": [
      "drivers.mjs",
      "config.mjs",
      "s7Driver.mjs",
      "s7Transport.mjs",
      "s7Values.mjs"
    ],
    "dependencies": []
  },
  "tcp-json": {
    "code": "TCP_JSON",
    "family": "TCP_JSON",
    "required": [
      "host",
      "port"
    ],
    "files": [
      "drivers.mjs",
      "config.mjs"
    ],
    "dependencies": []
  },
  "mqtt": {
    "code": "MQTT",
    "family": "MQTT",
    "required": [
      "host",
      "port"
    ],
    "files": [
      "drivers.mjs",
      "config.mjs",
      "mqttTelemetry.mjs"
    ],
    "dependencies": [
      "mqtt"
    ]
  },
  "generated": {
    "code": "GENERATED",
    "family": "SIMULATION",
    "required": [],
    "files": [
      "drivers.mjs",
      "config.mjs",
      "generated.mjs"
    ],
    "dependencies": []
  }
};
const registers=['boolean','uint16','int16','uint32','int32','float32'];
const properties={host:{type:'string',format:'hostname-or-ip'},port:{type:'integer',minimum:1,maximum:65535},unitId:{type:'integer',minimum:0,maximum:255},
  serialPath:{type:'string'},baudRate:{type:'integer',minimum:300,maximum:921600},parity:{enum:['none','even','odd']},dataBits:{enum:[7,8]},stopBits:{enum:[1,2]},
  rack:{type:'integer',minimum:0,maximum:7},slot:{type:'integer',minimum:0,maximum:31}};
export const packageError=(message,status=400)=>Object.assign(new Error(message),{status});

export const isBuiltinProtocol=id=>typeof id==='string'&&Object.hasOwn(drivers,id);

export async function resolvePackage(manifest,root=new URL('../communication/',import.meta.url)) {
  if(manifest?.format===driverFormat){
    const details=pluginDetails(manifest,isBuiltinProtocol);
    if(['ethercat','raw-tcp','bacnet-mstp','modbus-ascii','dnp3-tcp','dnp3-serial','ethernet-ip'].includes(manifest.protocolId)){
      for(const name of details.runtimeFiles){
        try{await access(new URL(name,root));}
        catch{throw packageError('The '+manifest.displayName+' Builder runtime is missing '+name+'.');}
      }
    }
    if(manifest.protocolId==='opc-ua'){
      try {
        require.resolve('node-opcua');
        for(const name of details.runtimeFiles)await access(new URL(name,root));
      } catch {throw packageError('Install the OPC UA Builder runtime and its node-opcua dependency first.');}
    }
    if(manifest.transport==='serial'){
      try{await import('serialport');}catch{throw packageError('The serialport runtime dependency or native binding is unavailable.');}
      details.dependencies=['serialport'];
      if(manifest.protocolId==='modbus-ascii'){
        try{require.resolve('modbus-serial');}catch{throw packageError('The modbus-serial runtime dependency is unavailable.');}
        details.dependencies.push('modbus-serial');
      }
    }
    return details;
  }
  if (!manifest || typeof manifest!=='object'||Array.isArray(manifest)) throw packageError('Supply a protocol package JSON object.');
  const keys=['format','protocolId','displayName','version','hostApi','adapter'];
  for(const key of Object.keys(manifest)) if(!keys.includes(key)) throw packageError('Unexpected package field: '+key);
  if(manifest.format!=='ngx.protocol-package/v1'||manifest.hostApi!==1)throw packageError('Incompatible package format or host API version.');
  if(typeof manifest.displayName!=='string'||!manifest.displayName.trim()||manifest.displayName.length>100)throw packageError('A display name of 1–100 characters is required.');
  if(typeof manifest.version!=='string'||! /^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/.test(manifest.version))throw packageError('Version must use major.minor.patch.');
  const id=manifest.protocolId;
  if(typeof id!=='string'||!Object.hasOwn(drivers,id)||manifest.adapter!=='builtin/'+id+'@1')throw packageError('The named adapter is not installed or is incompatible.');
  const driver=drivers[id];
  const files=[...new Set([...driver.files,'serialBus.mjs','generated.mjs','s7Values.mjs'])];
  for(const file of files){
    try{await access(new URL(file,root));}
    catch{throw packageError('Required adapter file is missing: '+file);}
  }
  for(const dependency of driver.dependencies) {
    try{require.resolve(dependency);}catch{throw packageError('Required runtime dependency is missing: '+dependency);}
  }
  if(id===nativeOpcUaId){
    if(manifest.version!==nativeOpcUa.manifest.version)throw packageError('Unsupported built-in OPC UA version.');
    return {...nativeOpcUa.details,code:driver.code,family:driver.family,adapter:manifest.adapter,
      runtimeFiles:files.map(file=>'server/communication/'+file),dependencies:driver.dependencies};
  }
  const fields=Object.fromEntries(driver.required.map(k=>[k,properties[k]]));
  if(id==='mqtt')Object.assign(fields,{
    host:{...properties.host,title:'Broker host'},port:{...properties.port,title:'Broker port'},
    brokerMode:{type:'string',title:'Broker mode',enum:['External Broker']},
    transport:{type:'string',title:'MQTT transport',enum:['mqtt:// (TCP)','mqtt://','mqtts:// (TLS)','mqtts://']},
    topic:{type:'string',title:'Topic',minLength:1,maxLength:512},
    qos:{type:'integer',title:'Subscription QoS',minimum:0,maximum:2},
    username:{type:'string',maxLength:160},passwordEnv:{type:'string',title:'Password environment variable',maxLength:89}
  });
  if(id==='modbus-rtu')fields.unitId={type:'integer',minimum:1,maximum:247};
  return {code:driver.code,family:driver.family,adapter:manifest.adapter,
    connectionSchema:{type:'object',required:driver.required,properties:fields},
    operations:['siemens-s7','modbus-rtu','modbus-tcp'].includes(id)?['read','confirmed-write']:id==='mqtt'?['read','publish']:['read'],
    dataTypes:id.startsWith('modbus')?[...registers,'float64']:id==='siemens-s7'?registers:id==='generated'?['number','boolean','string']:[...registers,'number','string'],
    runtimeFiles:files.map(file=>'server/communication/'+file),dependencies:driver.dependencies};
}
