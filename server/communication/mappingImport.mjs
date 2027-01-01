import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getDriverDefinition} from './pluginRegistry.mjs';
import {s7Coordinates} from './s7Values.mjs';
import {IMPORT_COLUMNS,aliases,parseCsv,resolveColumns,normalizePoint,normalizeHeader} from './mappingRows.mjs';
import {validateConfig,safeName,registerCount} from './config.mjs';

export const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const present=v=>v!==undefined&&v!==null&&v!=='';
function requireField(v,k){if(!present(v))throw new Error('Specify '+k+'.');return v;}
const projectKey=(device,key)=>fingerprint([device.id,key]).slice(0,32);
export function profileMapping(device,{point,mapping,modbus,defaults},review={}) {
 if(!device.protocol.startsWith('modbus')||!modbus)throw new Error('This profile requires its matching Modbus adapter.');
 if(!mapping?.read_allowed&&!mapping?.write_allowed)throw new Error('Specify a documented read or write access mode.');
 const access=mapping.write_allowed?(mapping.read_allowed?'read-write':'write'):'read';
 const type=point.data_type==='BOOL'?'boolean':point.data_type.toLowerCase();
 if(!['boolean','uint16','int16','uint32','int32','float32','float64'].includes(type))throw new Error('Unsupported runtime data type '+point.data_type);
 const singleWord=Number(modbus.register_count)===1 && ['uint16','int16'].includes(type);
 const order=review.byteOrder || (modbus.word_order==='BE'||(singleWord&&!modbus.word_order)?'ABCD':null);
 if(type!=='boolean' && !['ABCD','BADC','CDAB','DCBA'].includes(order))throw new Error('Specify byte/word order.');
 const divisor=Number(point.source_record?.divide_raw_by);
 const divisorOnly=Number.isFinite(divisor)&&divisor>0&&Number(point.scale)===1/divisor;
 const scale=Number(requireField(present(review.scale)?review.scale:point.scale,'scale'));
 const offset=Number(requireField(present(review.offset)?review.offset:(point.value_offset??(divisorOnly?0:null)),'offset'));
 const tag=safeName(device.name+'.'+point.point_code,'tag name');
 return {id:projectKey(device,point.id?'point:'+point.id:'csv:'+point.point_code),deviceId:device.id,tag,displayName:point.name,
  ...(point.id?{profilePointId:String(point.id)}:{}),...(point.unit?{unit:point.unit}:{}),type,scale,offset,
  area:({holding_register:'holding',input_register:'input',coil:'coil',discrete_input:'discrete'})[requireField(modbus.memory_area,'memory area')],
  address:Number(requireField(modbus.wire_address,'zero-based wire address')),byteOrder:order||'ABCD',access,
  ...(mapping.write_allowed?{writeFunctionCode:Number(requireField(modbus.write_function_code,'write function code')),writeEnabled:true,
    ...(present(defaults?.write_min)?{writeMin:Number(defaults.write_min)}:{}),...(present(defaults?.write_max)?{writeMax:Number(defaults.write_max)}:{})}:{}),
  enabled:defaults?.enabled_default!==false};
}
export function mergeMappings(base,device,incoming,{reviewSource=false}={}){
 const config=validateConfig(base),additions=[],rows=[],reviewedIds=new Set();
 const existingById=new Map(config.mappings.map((mapping,index)=>[mapping.id,index]));
 const usedTags=new Set(config.mappings.map(mapping=>mapping.tag));
 const modbus=['modbus-ascii','modbus-tcp','modbus-rtu'].includes(device.protocol);
 const occupied=new Set();
 function reserveRegisters(mapping,checkOverlap){
   for(let offset=0;offset<registerCount(mapping);offset++){
     const key=mapping.area+':'+(mapping.address+offset);
     if(checkOverlap&&occupied.has(key))throw new Error('Overlapping address on '+device.name+': '+mapping.tag);
     occupied.add(key);
   }
 }
 if(modbus)for(const saved of config.mappings){
   if(saved.deviceId===device.id)reserveRegisters(saved,false);
 }
 let updated=0;
 for(const raw of incoming){
   const m=validateConfig({version:1,devices:[device],mappings:[raw]}).mappings[0];
   if(reviewedIds.has(m.id))throw new Error('Duplicate source row: '+m.tag);
   reviewedIds.add(m.id);
   const index=existingById.get(m.id),old=config.mappings[index];
   if(old&&reviewSource&&device.protocol==='siemens-s7'&&m.profilePointId){
     const identity=['deviceId','profilePointId','s7Area','dbNumber','byteOffset','bitOffset','type','scale','offset'];
     if(identity.some(key=>old[key]!==m[key]))throw new Error('S7 source address or encoding conflicts with the saved mapping: '+old.tag);
     const refreshed={...old,access:m.access,enabled:m.enabled};
     for(const key of ['writeMin','writeMax']){
       if(m[key]===undefined)delete refreshed[key];else refreshed[key]=m[key];
     }
     config.mappings[index]=refreshed;
     rows.push(refreshed);
     if(!isDeepStrictEqual(old,refreshed))updated++;
     continue;
   }
   if(old&&reviewSource&&(modbus||device.protocol==='raw-tcp')){
     if(['deviceId','profilePointId','area','address','type','byteOrder','scale','offset'].some(key=>old[key]!==m[key]) ||
        !isDeepStrictEqual(old.driverFields,m.driverFields))throw new Error('Source address, encoding or scale conflicts with the saved mapping: '+old.tag);
     const refreshed={...old,access:m.access};
     for(const key of ['writeEnabled','writeFunctionCode','writeMin','writeMax','streamWrite']){
       if(m[key]===undefined)delete refreshed[key];
       else refreshed[key]=m[key];
     }
     if(!isDeepStrictEqual(old,refreshed))updated++;
     config.mappings[index]=refreshed;
     rows.push(refreshed);
     continue;
   }
   rows.push(m);
   if(old&&isDeepStrictEqual(old,m))continue;
   if(old||usedTags.has(m.tag))throw new Error('Conflicting tag or duplicate row: '+m.tag);
   if(modbus)reserveRegisters(m,true);
   usedTags.add(m.tag);
   additions.push(m);
 }
 return {config:validateConfig({...config,mappings:[...config.mappings,...additions]}),rows,added:additions.length,updated};
}

function protocolFields(device,plugin){
 const id=device.protocol;
 const base=['name','dataType','access','unit','scale','offset'];
 if(id==='bacnet-mstp')base.push('bacnetWriteMode','writeMin','writeMax');
 if(['dnp3-tcp','dnp3-serial','ethernet-ip'].includes(id))base.push('writeMin','writeMax');
 if(plugin)return [...new Set([...base,...Object.keys(plugin.details.mappingSchema.properties)])];
 if(id==='siemens-s7')return [...base,'address','s7Area','dbNumber','byteOffset','bitOffset','enabled','writeMin','writeMax'];
 if(id==='mqtt')return [...base,'topic','path'];
 if(id==='tcp-json')return [...base,'path'];
 if(id==='generated')return [...base,'value'];
 throw new Error('Unsupported mapping format.');
}
export function nonModbusMapping(device,values,plugin){
 const get=k=>requireField(values[k],k),tag=get('name'),rawType=get('dataType').toLowerCase(),type=rawType==='bool'?'boolean':rawType;
 const access=get('access').toLowerCase();
 const bacnet=device.protocol==='bacnet-mstp';
 const writeCapableHost=['dnp3-tcp','dnp3-serial','ethernet-ip'].includes(device.protocol);
 const modes={r:'read',ro:'read',read:'read','read-only':'read',rw:'read-write','read/write':'read-write','read-write':'read-write',w:'write',wo:'write',write:'write','write-only':'write'};
 if(!Object.hasOwn(modes,access)||(!bacnet&&!writeCapableHost&&device.protocol!=='ethercat'&&modes[access]==='write'))throw new Error(bacnet||writeCapableHost?'Specify access (R, W or RW).':'Specify readable access (R or RW).');
 const m={id:projectKey(device,'csv:'+tag),deviceId:device.id,tag,displayName:tag,type,scale:values.scale||1,offset:values.offset||0,
  access:bacnet||writeCapableHost||['ethercat','siemens-s7','opc-ua','opc-ua-native'].includes(device.protocol)?modes[access]:'read',...(values.unit?{unit:values.unit}:{})};
 if((bacnet||writeCapableHost)&&m.access!=='read'){
   if(bacnet&&present(values.bacnetWriteMode))m.bacnetWriteMode=values.bacnetWriteMode;
   for(const field of ['writeMin','writeMax'])if(present(values[field]))m[field]=Number(values[field]);
 }
 if(plugin){
   m.driverFields=Object.fromEntries(Object.keys(plugin.details.mappingSchema.properties).filter(k=>present(values[k])).map(k=>[k,values[k]]));
 }
 if(device.protocol==='siemens-s7'){
   values=s7Coordinates(values,type);
   if(present(values.enabled)){
     if(!/^(true|false|1|0)$/i.test(values.enabled))throw new Error('Specify true or false for polling.');
     m.enabled=/^(true|1)$/i.test(values.enabled);
   }
   if(m.access==='read-write')for(const key of ['writeMin','writeMax'])if(present(values[key]))m[key]=Number(values[key]);
   m.s7Area=values.s7Area?.toUpperCase() || 'DB';
   if(m.s7Area==='DB')m.dbNumber=get('dbNumber');
   m.byteOffset=get('byteOffset');
   if(type==='boolean')m.bitOffset=get('bitOffset');
 }
 if(device.protocol==='mqtt'){m.topic=get('topic');m.path=values.path||'';}
 if(device.protocol==='tcp-json')m.path=get('path');
 if(device.protocol==='generated'){const raw=get('value');if(type==='boolean'&&!['true','false'].includes(raw))throw new Error('Specify true or false.');m.generator={mode:'fixed',value:type==='boolean'?raw==='true':type==='string'?raw:Number(raw)};}
 return m;
}

export function previewMappingFile(base,deviceId,input){
 const config=validateConfig(base),device=config.devices.find(d=>d.id===deviceId);
 if(!device)throw new Error('Choose a configured device.');
 if(typeof input?.csv!=='string'||Buffer.byteLength(input.csv)>1024*1024)throw new Error('Choose a UTF-8 CSV of at most 1 MiB.');
 const records=parseCsv(input.csv),headers=(records.shift()||[]).map(s=>s.trim());
 if(!records.length||!headers.length||headers.some(h=>!h||h.length>160)||new Set(headers.map(normalizeHeader)).size!==headers.length)throw new Error('Supply unique column headings and at least one data row.');
 const modbus=['modbus-ascii','modbus-tcp','modbus-rtu'].includes(device.protocol);
 const plugin=getDriverDefinition(device.protocol,device.protocolVersion||'1.0.0');
 const fields=modbus?IMPORT_COLUMNS:protocolFields(device,plugin);
 const result={headers,fields,columns:{},rows:[],errors:[],added:0};
 try{
   if(modbus)result.columns=resolveColumns(headers,input.columnMapping);
   else for(const k of fields){
     const h=Object.hasOwn(input.columnMapping||{},k)?input.columnMapping[k]:headers.find(s=>(aliases[k]||[k]).some(a=>normalizeHeader(s)===normalizeHeader(a)));
     if(h&&!headers.includes(h))throw new Error('Missing selected column: '+h);
     if(h)result.columns[k]=h;
   }
   for(const [i,cells] of records.entries()){
     try{
       if(cells.length!==headers.length)throw new Error('Column count differs from header.');
       const original=Object.fromEntries(headers.map((h,j)=>[h,cells[j]]));
       if(modbus){
         const row=normalizePoint(original,result.columns,i);
         if(row.errors.length)throw new Error(row.errors.join(' '));
         if(!result.columns.scale&&!result.columns.divideRawBy&&!present(input.review?.scale))throw new Error('Supply the engineering scale or explicitly review a scale override.');
         result.rows.push(profileMapping(device,row.normalized,input.review));
       }else result.rows.push(nonModbusMapping(device,Object.fromEntries(Object.entries(result.columns).map(([k,h])=>[k,original[h].trim()])),plugin));
     }catch(e){result.errors.push('Row '+(i+2)+': '+e.message);}
   }
   if(!result.errors.length)Object.assign(result,mergeMappings(config,device,result.rows,{reviewSource:true}));
 }catch(e){result.errors.push(e.message);}
 return result;
}
