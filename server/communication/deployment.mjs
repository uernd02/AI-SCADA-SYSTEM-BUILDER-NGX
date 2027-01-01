import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {registerCount,validateConfig} from './config.mjs';
import {isDeepStrictEqual} from 'node:util';
import {resolvePackage,isBuiltinProtocol} from '../protocol-packages/contract.mjs';
import {verifyDriverArchive} from '../protocol-packages/archive.mjs';
import {setDriverPlugins} from './pluginRegistry.mjs';

export const packageSnapshot=Symbol('selected protocol manifests');
export const pluginSnapshot=Symbol('installed driver archives');

export function exportDriverArchives(project,packages,trustedPublishers){
 const artifacts=project[pluginSnapshot]||[];
 const index=[],files=[];
 const publishers={...trustedPublishers};
 for(const manifest of packages){
   const driver=artifacts.find(record=>record.manifest.protocolId===manifest.protocolId&&record.manifest.version===manifest.version);
   if(!driver){
     if(!isBuiltinProtocol(manifest.protocolId))throw new Error('Missing installed driver archive for '+manifest.protocolId+' '+manifest.version+'.');
     continue;
   }
   if(!isDeepStrictEqual(driver.registration??driver.manifest,manifest))throw new Error('The signed driver differs from its selected manifest.');
   const publisher=driver.manifest.publisher;
   if(Object.hasOwn(publishers,publisher)&&publishers[publisher]!==driver.publicKey){
     throw new Error('Conflicting public keys for driver publisher '+publisher+'.');
   }
   publishers[publisher]=driver.publicKey;
   const sha256=createHash('sha256').update(driver.archive).digest('hex');
   if(sha256!==driver.sha256)throw new Error('Installed driver package integrity check failed.');
   index.push({protocolId:driver.manifest.protocolId,version:driver.manifest.version,sha256,publicKey:driver.publicKey});
   files.push({name:'server/communication/installed/'+sha256+'.ngxdriver',data:driver.archive});
 }
 if(index.length)files.push({name:'server/communication/installed/index.json',data:JSON.stringify(index,null,2)});
 files.push({name:'server/protocol-packages/trusted-publishers.json',data:JSON.stringify(publishers,null,2)});
 return files;
}
export async function deploymentPackages(project) {
 const result=[],seen=new Set();
 for(const device of project.communication?.devices||[]){
   const version=device.protocolVersion||'1.0.0',key=device.protocol+'/'+version;
   if(seen.has(key))continue;
   const saved=project[packageSnapshot]?.find(m=>m.protocolId===device.protocol&&m.version===version);
   if(!saved&&version!=='1.0.0')throw new Error('Missing selected protocol package '+key+'. Export from its configured project.');
   const manifest=saved||{format:'ngx.protocol-package/v1',hostApi:1,protocolId:device.protocol,version,displayName:device.protocol,adapter:'builtin/'+device.protocol+'@1'};
   await resolvePackage(manifest);result.push(manifest);seen.add(key);
 }
 return result;
}

export async function readPinnedDrivers(packages){
 const directory=new URL('./installed/',import.meta.url);
 let index;
 try{index=JSON.parse(await readFile(new URL('index.json',directory),'utf8'));}
 catch(error){
   if(error.code==='ENOENT'&&packages.every(p=>isBuiltinProtocol(p.protocolId)))return [];
   throw error;
 }
 if(!Array.isArray(index))throw new Error('Invalid exported driver index.');
 const records=[],seen=new Set();
 for(const pin of index){
   const manifest=packages.find(p=>p.protocolId===pin?.protocolId&&p.version===pin.version);
   if(!manifest||seen.has(manifest)||!/^[0-9a-f]{64}$/.test(pin.sha256))throw new Error('Exported driver index does not match the required protocol versions.');
   seen.add(manifest);
   const archive=await readFile(new URL(pin.sha256+'.ngxdriver',directory));
   const digest=createHash('sha256').update(archive).digest('hex');
   if(digest!==pin.sha256)throw new Error('Exported driver integrity check failed for '+manifest.protocolId+'.');
   const verified=await verifyDriverArchive(archive,{publicKey:pin.publicKey});
   if(!isDeepStrictEqual(verified.registration??verified.manifest,manifest))throw new Error('The signed driver manifest differs from the pinned version.');
   records.push({...verified,archive,selectable:true});
 }
 if(packages.some(p=>!isBuiltinProtocol(p.protocolId)&&!seen.has(p)))throw new Error('Missing exported driver pin for a required protocol.');
 return records;
}

let runtimePackages;
export function readRuntimePackages(){
 if(!runtimePackages){
   runtimePackages=(async()=>{
     const manifests=JSON.parse(await readFile(new URL('./required-protocols.json',import.meta.url),'utf8'));
     for(const manifest of manifests)await resolvePackage(manifest);
     const drivers=await readPinnedDrivers(manifests);
     return {manifests,drivers};
   })().catch(error=>{runtimePackages=undefined;throw error;});
 }
 return runtimePackages;
}
// Older runtimes could persist readable profile points only. Apply the reviewed
// profile access once so later local edits and removals survive restarts.
async function upgradeProfileAccess(client, scope, config) {
 const devices = config.devices.filter(device => device.protocol === 'modbus-rtu' && device.profileId);
 const reviewed = config.mappings.filter(point => point.profilePointId &&
   ['write','read-write'].includes(point.access) && devices.some(device => device.id === point.deviceId));
 if (!reviewed.length) return;
 await client.query('ALTER TABLE communication_settings ADD COLUMN IF NOT EXISTS profile_access_reviewed boolean NOT NULL DEFAULT false');
 const {rows:[stored]} = await client.query('SELECT config,profile_access_reviewed FROM communication_settings WHERE scope=$1 FOR UPDATE',[scope]);
 if (stored.profile_access_reviewed) return;
 const local = JSON.parse(stored.config);
 let changed = false;
 for (const point of reviewed) {
   const device = devices.find(item => item.id === point.deviceId);
   if (!local.devices.some(item => item.id === device.id && item.protocol === device.protocol && item.profileId === device.profileId)) continue;
   const saved = local.mappings.find(item => item.id === point.id);
   if (saved) {
     const sameSource = ['deviceId','profilePointId','area','address','type','scale','offset','byteOrder'].every(key => saved[key] === point[key]);
     if (sameSource && saved.access === 'read' && point.access === 'read-write') {
       for (const key of ['access','writeEnabled','writeFunctionCode','writeMin','writeMax']) {
         if (point[key] !== undefined) saved[key] = point[key];
       }
       changed = true;
     }
     continue;
   }
   // Only write-only rows were impossible to save in the previous runtime.
   if (point.access !== 'write') continue;
   const overlap = local.mappings.some(item => item.tag === point.tag || item.deviceId === device.id &&
     (item.profilePointId === point.profilePointId || item.area === point.area &&
       item.address < point.address + registerCount(point) && point.address < item.address + registerCount(item)));
   if (overlap) continue;
   local.mappings.push(point);
   changed = true;
 }
 if (changed) {
   await client.query('UPDATE communication_settings SET config=$2,updated_at=$3,profile_access_reviewed=true WHERE scope=$1',[scope,JSON.stringify(local),Date.now()]);
 } else {
   await client.query('UPDATE communication_settings SET profile_access_reviewed=true WHERE scope=$1',[scope]);
 }
}
export async function seedRuntimeRegistry(client,project,scope) {
 const {manifests:packages,drivers}=await readRuntimePackages();
 setDriverPlugins(drivers.filter(driver=>!driver.registration));
 const config=validateConfig(project.communication||{version:1,devices:[],mappings:[]});
 for(const d of config.devices){
   if(!packages.some(p=>p.protocolId===d.protocol&&p.version===(d.protocolVersion||'1.0.0')))throw new Error('Missing runtime adapter version for '+d.name+'.');
 }
 await client.query('CREATE TABLE IF NOT EXISTS communication_settings(scope text PRIMARY KEY,config text NOT NULL,updated_at bigint NOT NULL)');
 await client.query('INSERT INTO communication_settings(scope,config,updated_at) VALUES($1,$2,$3) ON CONFLICT(scope) DO NOTHING',[scope,JSON.stringify(config),Date.now()]);
 await upgradeProfileAccess(client,scope,config);
}
