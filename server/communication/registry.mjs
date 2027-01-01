import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {registerCount} from './config.mjs';
import {isSerialModbus,portKey} from './serialBus.mjs';
import {tagCatalog} from '../featurePlan.mjs';
import {canWriteSlmp,slmpRange} from './slmpWrite.mjs';
export const registryRevision=config=>createHash('sha256').update(JSON.stringify(config??null)).digest('hex');
const writable = point => point.access === 'write' || point.access === 'read-write';
function sameModbusDevice(saved, device) {
  if (saved.protocol !== device.protocol) return false;
  if (saved.id === device.id) return true;
  if ((saved.unitId ?? 1) !== (device.unitId ?? 1)) return false;
  return isSerialModbus(device.protocol) ? portKey(saved.serialPath) === portKey(device.serialPath)
    : saved.host === device.host && (saved.port ?? 502) === (device.port ?? 502);
}
function reviewedPoints(communication, device) {
  const ids = new Set((communication?.devices ?? []).filter(d => sameModbusDevice(d,device)).map(d => d.id));
  return (communication?.mappings ?? []).filter(m => ids.has(m.deviceId) && m.profilePointId);
}
function respectsProfile(points, mapping) {
  return points.every(point => {
    const overlaps = point.area === mapping.area && point.address < mapping.address + registerCount(mapping) &&
      mapping.address < point.address + registerCount(point);
    if (point.id !== mapping.id && !overlaps) return true;
    const defaults = {byteOrder:'ABCD',scale:1,offset:0};
    return ['id','deviceId','profilePointId','access','area','address','type','writeFunctionCode','scale',
      'offset','byteOrder','writeMin','writeMax'].every(key => (point[key] ?? defaults[key]) === (mapping[key] ?? defaults[key]));
  });
}
export function modbusWriteAllowed(communication, device, mapping) {
  return ['modbus-ascii','modbus-rtu','modbus-tcp'].includes(device.protocol) && mapping.deviceId === device.id &&
    mapping.enabled !== false && writable(mapping) && respectsProfile(reviewedPoints(communication,device),mapping);
}
export function slmpWriteAllowed(communication,device,mapping) {
  if (!canWriteSlmp(device) || mapping.deviceId !== device.id || mapping.enabled === false ||
      mapping.access !== 'read-write' || mapping.writeEnabled !== true) return false;
  const {bit,start,count}=slmpRange(mapping);
  const devices=new Set(communication.devices.filter(d=>d.protocol==='slmp-tcp' &&
    d.host.toLowerCase()===device.host.toLowerCase() && d.port===device.port).map(d=>d.id));
  return communication.mappings.every(other=>{
    if(other.id===mapping.id||!devices.has(other.deviceId))return true;
    let range;
    try{range=slmpRange(other);}catch{return true;}
    return range.bit!==bit||range.start>=start+count||start>=range.start+range.count;
  });
}
function containsReference(value,tag,id,field=''){
 if(Array.isArray(value))return value.some(v=>containsReference(v,tag,id,field));
 if(value&&typeof value==='object')return Object.entries(value).some(([k,v])=>containsReference(v,tag,id,k));
 return typeof value==='string'&&(
   /^(?:tag|tags|tagName|sourceTag|targetTag|processTag)$/i.test(field)&&value===tag ||
   /^(?:mappingId|tagId)$/i.test(field)&&value===id);
}
export function protectReferences(previous,next,project,external=[]){
 if(!previous)return;
 for(const device of next.devices || []){
   if (!['modbus-ascii','modbus-rtu','modbus-tcp'].includes(device.protocol)) continue;
   const saved=previous.devices?.find(d=>d.id===device.id && d.protocol===device.protocol);
   if (saved?.profileId && saved.profileId!==device.profileId)
     throw Object.assign(new Error('The saved catalog profile controls write access for this device.'), {status:409});
   const points=reviewedPoints(previous,device);
   if (points.length && next.mappings.some(m=>m.deviceId===device.id && writable(m) && !respectsProfile(points,m)))
     throw Object.assign(new Error('The saved catalog mapping controls write access for this register.'), {status:409});
 }
 const design=project?new Set(tagCatalog({...project,communication:undefined,simulation:{tags:{}}}).map(t=>t.name)):new Set();
 const nextById=new Map(next.mappings.map(mapping=>[mapping.id,mapping]));
 for(const old of previous.mappings||[]){
   const m=nextById.get(old.id);
   if(m&&m.tag===old.tag&&m.deviceId===old.deviceId&&m.type===old.type&&!(m.enabled===false&&old.enabled!==false)){
     if(!external.some(r=>r.mapping_id===old.id)||isDeepStrictEqual({...m,displayName:undefined,unit:undefined,writeEnabled:undefined},{...old,displayName:undefined,unit:undefined,writeEnabled:undefined}))continue;
   }
   const usage=design.has(old.tag)?'the process design':containsReference(project?.scadaFeatures?.config,old.tag,old.id)?'configured features':
     external.find(r=>r.mapping_id===old.id)?.source;
   if(usage)throw Object.assign(new Error('Tag '+old.tag+' is referenced by '+usage+'. Update that reference first. Its display name can be changed independently.'),{status:409});
 }
}
