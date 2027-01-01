// Portable metadata shared by the builder and its standalone exports.
export const driverFormat='ngx.driver/v1';
// The session implementation is supplied by the host, never by uploaded JavaScript.
export const ethercatEntry='host/ethercat@1';
export const ethercatWorkerBinary=process.platform==='win32'?'ethercat-worker.exe':'ethercat-worker';
export const ethercatRuntimeFiles=['ethercatDriver.mjs',ethercatWorkerBinary];
export const opcUaEntry='host/opc-ua@1';
export const rawTcpEntry='host/raw-tcp@1';
export const modbusAsciiEntry='host/modbus-ascii@1';
export const bacnetMstpEntry='host/bacnet-mstp@1';
export const bacnetMstpRuntimeFiles=['bacnetMstpDriver.mjs','bacnetMstpLink.mjs','bacnetMstpClient.mjs','serialBus.mjs'];
export const dnp3TcpEntry='host/dnp3-tcp@1';
export const dnp3SerialEntry='host/dnp3-serial@1';
export const dnp3TcpRuntimeFiles=['dnp3Driver.mjs','dnp3Client.mjs','dnp3Link.mjs','dnp3Frame.mjs'];
export const dnp3SerialRuntimeFiles=['dnp3Driver.mjs','dnp3Client.mjs','dnp3Link.mjs','dnp3Frame.mjs','serialBus.mjs'];
export const ethernetIpEntry='host/ethernet-ip@1';
export const ethernetIpRuntimeFiles=['eipDriver.mjs','eipClient.mjs','eipCipCodec.mjs','eipEncapsulation.mjs'];
export const driverError=(message,status=400)=>Object.assign(new Error(message),{status});
const own=(object,key)=>Object.hasOwn(object,key);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const identifier=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const valueTypes=['number','string','boolean','uint16','int16','uint32','int32','float32'];
const fieldTypes=['string','number','integer','boolean'];

function expect(ok,message){if(!ok)throw driverError(message);}
function allowedKeys(input,allowed,where){
  expect(object(input),where+' must be an object.');
  for(const key of Object.keys(input))expect(allowed.includes(key),'Unsupported '+where+' field: '+key);
}
function label(value,max){return typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/u.test(value);}
function fits(field,v){
  if(field.type==='integer'?!Number.isSafeInteger(v):field.type==='number'?!Number.isFinite(v):typeof v!==field.type)return false;
  if(typeof v==='string'&&(v.length>1024||v.length<(field.minLength??0)||v.length>(field.maxLength??1024)))return false;
  if(typeof v==='number'&&(v<(field.minimum??-Infinity)||v>(field.maximum??Infinity)))return false;
  return true;
}
function schema(value,name){
  allowedKeys(value,['type','properties','required','additionalProperties','title','description'],name);
  expect(value.type==='object'&&object(value.properties)&&Object.keys(value.properties).length<=48,'Invalid '+name+' object schema.');
  expect(value.additionalProperties===undefined||value.additionalProperties===false,'Only declared '+name+' properties are supported.');
  if(value.title!==undefined)expect(label(value.title,120),'Invalid '+name+' title.');
  if(value.description!==undefined)expect(label(value.description,500),'Invalid '+name+' description.');
  const required=value.required??[];
  expect(Array.isArray(required)&&required.length<=48&&new Set(required).size===required.length&&required.every(k=>typeof k==='string'&&own(value.properties,k)),'Invalid '+name+' required fields.');
  for(const [key,field] of Object.entries(value.properties)){
    expect(/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(key)&&!own(Object.prototype,key)&&key!=='prototype','Invalid '+name+' field name.');
    allowedKeys(field,['type','title','description','default','enum','minimum','maximum','minLength','maxLength'],name+'.'+key);
    expect(fieldTypes.includes(field.type),'Unsupported field type in '+name+'.'+key);
    if(field.title!==undefined)expect(label(field.title,120),'Invalid field title: '+key);
    if(field.description!==undefined)expect(label(field.description,500),'Invalid field description: '+key);
    for(const bound of ['minimum','maximum'])if(own(field,bound))expect(['number','integer'].includes(field.type)&&Number.isFinite(field[bound]),'Invalid numeric limit: '+key);
    for(const bound of ['minLength','maxLength'])if(own(field,bound))expect(field.type==='string'&&Number.isSafeInteger(field[bound])&&field[bound]>=0&&field[bound]<=1024,'Invalid string limit: '+key);
    expect(!(field.minimum>field.maximum||field.minLength>field.maxLength),'Reversed limits: '+key);
    if(field.enum!==undefined)expect(Array.isArray(field.enum)&&field.enum.length>0&&field.enum.length<=64&&new Set(field.enum).size===field.enum.length&&field.enum.every(v=>fits(field,v)),'Invalid enum: '+key);
    if(own(field,'default'))expect(fits(field,field.default)&&(!field.enum||field.enum.includes(field.default)),'Invalid default: '+key);
  }
  return {...value,required,additionalProperties:false};
}
export function pluginDetails(m,isBuiltin){
  allowedKeys(m,['format','hostApi','protocolId','displayName','version','publisher','transport','entry','wasmSha256','connectionSchema','mappingSchema','dataTypes','operations'],'driver manifest');
  expect(m.format===driverFormat&&m.hostApi===1,'Incompatible driver format or host API.');
  expect(typeof m.protocolId==='string'&&m.protocolId.length<=48&&identifier.test(m.protocolId)&&!isBuiltin(m.protocolId)&&!own(Object.prototype,m.protocolId)&&m.protocolId!=='prototype','Invalid or reserved protocol ID.');
  expect(typeof m.publisher==='string'&&m.publisher.length<=64&&identifier.test(m.publisher)&&!own(Object.prototype,m.publisher),'Invalid publisher ID.');
  expect(label(m.displayName,100),'Invalid driver display name.');
  expect(typeof m.version==='string'&&/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(m.version),'Driver version must use major.minor.patch.');
  const ethercat=m.entry===ethercatEntry;
  expect(['tcp','serial'].includes(m.transport)||ethercat&&m.transport==='ethercat','Unsupported driver transport.');
  const opcUa=m.entry===opcUaEntry;
  const bacnetMstp=m.entry===bacnetMstpEntry;
  const modbusAscii=m.entry===modbusAsciiEntry;
  const dnp3Tcp=m.entry===dnp3TcpEntry;
  const dnp3Serial=m.entry===dnp3SerialEntry;
  const ethernetIp=m.entry===ethernetIpEntry;
  if(ethercat||m.protocolId==='ethercat'){
    expect(ethercat&&m.protocolId==='ethercat'&&m.publisher==='ngx-ethercat'&&m.transport==='ethercat'&&!own(m,'wasmSha256'),'Invalid EtherCAT adapter.');
  }else if(modbusAscii||m.protocolId==='modbus-ascii'){
    expect(modbusAscii&&m.protocolId==='modbus-ascii'&&m.publisher==='ngx-modbus-ascii'&&m.transport==='serial'&&!own(m,'wasmSha256'),'Invalid Modbus ASCII adapter.');
  }else if(opcUa||m.protocolId==='opc-ua'){
    expect(opcUa&&m.protocolId==='opc-ua'&&m.publisher==='ngx-opc-ua'&&m.transport==='tcp'&&!own(m,'wasmSha256'),'Invalid OPC UA session adapter.');
  }else if(m.entry===rawTcpEntry||m.protocolId==='raw-tcp'){
    expect(m.entry===rawTcpEntry&&m.protocolId==='raw-tcp'&&m.publisher==='ngx-raw-tcp'&&m.transport==='tcp'&&!own(m,'wasmSha256'),'Invalid Raw TCP session adapter.');
  }else if(bacnetMstp||m.protocolId==='bacnet-mstp'){
    expect(bacnetMstp&&m.protocolId==='bacnet-mstp'&&m.publisher==='ngx-bacnet-mstp'&&m.transport==='serial'&&!own(m,'wasmSha256'),'Invalid BACnet MS/TP session adapter.');
  }else if(dnp3Tcp||m.protocolId==='dnp3-tcp'){
    expect(dnp3Tcp&&m.protocolId==='dnp3-tcp'&&m.publisher==='ngx-dnp3-tcp'&&m.transport==='tcp'&&!own(m,'wasmSha256'),'Invalid DNP3 over IP session adapter.');
  }else if(dnp3Serial||m.protocolId==='dnp3-serial'){
    expect(dnp3Serial&&m.protocolId==='dnp3-serial'&&m.publisher==='ngx-dnp3-serial'&&m.transport==='serial'&&!own(m,'wasmSha256'),'Invalid DNP3 Serial session adapter.');
  }else if(ethernetIp||m.protocolId==='ethernet-ip'){
    expect(ethernetIp&&m.protocolId==='ethernet-ip'&&m.publisher==='ngx-ethernet-ip'&&m.transport==='tcp'&&!own(m,'wasmSha256'),'Invalid EtherNet/IP session adapter.');
  }else expect(m.entry==='driver.wasm'&&/^[a-f0-9]{64}$/.test(m.wasmSha256),'Invalid WebAssembly entry or checksum.');
  if(ethercat){
    expect(JSON.stringify(m.operations)===JSON.stringify(['read','confirmed-write']),'Invalid EtherCAT operations.');
  }else if((m.entry===rawTcpEntry || opcUa) && m.operations?.includes('confirmed-write')){
    expect(Array.isArray(m.operations)&&m.operations.length===2&&m.operations[0]==='read'&&m.operations[1]==='confirmed-write','Invalid confirmed-write operations.');
  }else if(bacnetMstp||modbusAscii||dnp3Tcp||dnp3Serial||ethernetIp){
    expect(Array.isArray(m.operations)&&m.operations.length===2&&m.operations[0]==='read'&&m.operations[1]==='confirmed-write','This host adapter requires read and confirmed-write operations.');
  }else expect(Array.isArray(m.operations)&&m.operations.length===1&&m.operations[0]==='read','Driver API v1 supports the read operation.');
  expect(Array.isArray(m.dataTypes)&&m.dataTypes.length>0&&new Set(m.dataTypes).size===m.dataTypes.length&&m.dataTypes.every(v=>(valueTypes.includes(v)||modbusAscii&&v==='float64')),'Unsupported driver data types.');
  const connectionSchema=schema(m.connectionSchema,'connectionSchema'),mappingSchema=schema(m.mappingSchema,'mappingSchema');
  const endpoint=ethercat?{interfaceName:'string',position:'integer',vendorId:'integer',productCode:'integer',revision:'integer'}:m.transport==='tcp'?{host:'string',port:'integer'}:{serialPath:'string'};
  for(const [key,type] of Object.entries(endpoint))expect(connectionSchema.required.includes(key)&&connectionSchema.properties[key]?.type===type,'Declare required '+key+' as '+type+'.');
  const code=m.protocolId.toUpperCase().replaceAll('-','_');
  return {code,family:modbusAscii?'MODBUS':(dnp3Tcp||dnp3Serial)?'DNP3':ethernetIp?'ETHERNET_IP':code,adapter:m.protocolId,transport:m.transport,connectionSchema,mappingSchema,
    operations:m.operations,dataTypes:m.dataTypes,runtimeFiles:ethercat?ethercatRuntimeFiles:modbusAscii?['drivers.mjs','serialBus.mjs','config.mjs']:bacnetMstp?bacnetMstpRuntimeFiles:dnp3Tcp?dnp3TcpRuntimeFiles:dnp3Serial?dnp3SerialRuntimeFiles:ethernetIp?ethernetIpRuntimeFiles:opcUa?['opcUaDriver.mjs','opcUaSession.mjs','opcUaDiscovery.mjs']:m.entry===rawTcpEntry?['rawTcpDriver.mjs','rawTcpProfile.mjs']:['driver.wasm'],dependencies:opcUa?['node-opcua']:[]};
}
