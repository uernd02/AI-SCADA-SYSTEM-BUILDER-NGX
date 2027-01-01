import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {convertValue} from './config.mjs';

const defaultWorkerName=process.platform==='win32'?'./ethercat-worker.exe':'./ethercat-worker';
const workerPath=fileURLToPath(new URL(defaultWorkerName,import.meta.url));
const buses=new Map();
const outputOwners=new Set();
const wireTypes={boolean:'BOOL',int16:'INT16',uint16:'UINT16',int32:'INT32',uint32:'UINT32',float32:'REAL32',string:'STRING'};
const virtualNameRe=/loopback|^lo$|^docker|^veth|^br-|^virbr|^tun\d*|^tap\d*|^tailscale|^wg\d*/i;
const virtualDescRe=/loopback|wan miniport|vmware|virtualbox|vbox|hyper-v|vethernet|wi-fi direct|virtual adapter|bluetooth|teredo|isatap|tap-windows|wintun|wireguard|zerotier|tailscale|vpn|kernel debug|remote ndis/i;
const wirelessNameRe=/^wl/i;
const wirelessDescRe=/wi-fi|wifi|wireless|802\.11|wlan/i;

export function isAutoInterface(name) {
  return typeof name!=='string'||!name.trim()||/^(auto|any|\*)$/i.test(name.trim());
}

export function classifyEthercatInterface(iface) {
  const name=typeof iface==='string'?iface:String(iface?.name||'');
  const description=typeof iface==='string'?iface:String(iface?.description||iface?.name||'');
  if(name==='fixture0')return {name,description,physical:true,virtual:false,wireless:false};
  const virtual=virtualNameRe.test(name)||virtualDescRe.test(description);
  const wireless=!virtual&&(wirelessNameRe.test(name)||wirelessDescRe.test(description));
  return {name,description,physical:!virtual&&!wireless,virtual,wireless};
}

export function sortEthercatInterfaces(list=[]) {
  return list.map(classifyEthercatInterface).sort((a,b)=>{
    const rank=x=>x.physical?0:x.wireless?1:2;
    return rank(a)-rank(b)||a.description.localeCompare(b.description);
  });
}

export function selectCandidateInterfaces(list=[]) {
  const sorted=sortEthercatInterfaces(list);
  const physical=sorted.filter(x=>x.physical);
  if(physical.length)return physical;
  return sorted.filter(x=>!x.virtual);
}

function matchesSlaveIdentity(slave,cfg) {
  return Number(slave?.position)===Number(cfg?.position)
    &&Number(slave?.vendorId)===Number(cfg?.vendorId)
    &&Number(slave?.productCode)===Number(cfg?.productCode)
    &&Number(slave?.revision)===Number(cfg?.revision);
}

function formatSlaveSummary(slaves=[]) {
  if(!slaves.length)return 'no slaves replied';
  return 'found '+slaves.map(s=>`Pos ${s.position}: ${s.name||'Slave'} [Vendor ${s.vendorId}, Product ${s.productCode}, Rev ${s.revision}]`).join(', ');
}

function shortenNicError(message) {
  return String(message||'unknown error').replace(/\s+on\s+\\Device\\NPF_\{[^}]+\}/ig,'').trim();
}

function startWorker(onStop) {
  const command=process.env.NGX_ETHERCAT_WORKER || workerPath;
  const args=process.env.NGX_ETHERCAT_FIXTURE==='1'?['--fixture']:[];
  const child=spawn(command,args,{stdio:['pipe','pipe','pipe'],windowsHide:true});
  let sequence=0, failure, diagnostic='';
  const pending=new Map();
  child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-1200);});
  const stop=error=>{
    if(!failure){failure=error;onStop?.();}
    for(const item of pending.values()){clearTimeout(item.timer);item.reject(failure);}
    pending.clear();
  };
  child.once('error',err=>stop(new Error('Cannot start native EtherCAT worker. Build server/communication/native or set NGX_ETHERCAT_WORKER. '+err.message)));
  child.stdin.on('error',stop);
  child.once('close',()=>stop(new Error(diagnostic.trim()||'EtherCAT worker closed. Reconnect the device.')));
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
    let reply;
    try {reply=JSON.parse(line);} catch {stop(new Error('Invalid EtherCAT worker reply'));child.kill();return;}
    const item=pending.get(reply.id);
    if(!item)return;
    pending.delete(reply.id);clearTimeout(item.timer);
    if(reply.error)item.reject(new Error(reply.error));else item.resolve(reply.result);
  });
  const closed=new Promise(resolve=>child.once('close',resolve));
  return {
    async call(request,timeout) {
      if(failure)throw failure;
      if(pending.size>=128)throw new Error('EtherCAT interface is busy');
      const id=++sequence;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{
          stop(new Error('EtherCAT request timed out. A pending write may have taken effect.'));child.stdin.end();
          const kill=setTimeout(()=>child.kill(),1000);kill.unref();
        },timeout);
        pending.set(id,{resolve,reject,timer});
        child.stdin.write(JSON.stringify({...request,id,deadline:Date.now()+timeout})+'\n');
      });
    },
    close(){stop(new Error('EtherCAT session ended'));child.stdin.end();return closed;}
  };
}

async function acquire(name) {
  let bus=buses.get(name);
  if(bus?.closing){await bus.closing;return acquire(name);}
  if(!bus){
    bus={refs:0};
    bus.worker=startWorker(()=>{if(buses.get(name)===bus)buses.delete(name);});
    buses.set(name,bus);
  }
  bus.refs++;
  let released=false;
  return {call:(request,timeout)=>bus.worker.call({...request,interfaceName:name},timeout),
    release(){
      if(released)return;
      released=true;
      if(--bus.refs===0){
        bus.closing=bus.worker.close().finally(()=>{if(buses.get(name)===bus)buses.delete(name);});
        return bus.closing;
      }
    }};
}

async function listHostInterfaces() {
  const worker=startWorker();
  try{
    const res=await worker.call({op:'interfaces'},10000);
    return sortEthercatInterfaces(res?.interfaces||[]);
  }finally{await worker.close();}
}

async function probeNicSlaves(nic,signal,{allowOpenBus=true,timeout=15000}={}) {
  if(signal?.aborted)throw new Error('EtherCAT connection closed.');
  const existing=buses.get(nic.name);
  if(existing&&!existing.closing){
    if(!allowOpenBus)return {nic,ok:false,skipped:true,slaves:[],error:'Interface is currently in use by a connected device'};
    try{
      const res=await existing.worker.call({op:'scan',interfaceName:nic.name},Math.min(timeout,10000));
      const slaves=(res?.slaves||[]).map(s=>({...s,interfaceName:nic.name,interfaceDescription:nic.description}));
      return {nic,ok:true,slaves,reusedBus:true};
    }catch(error){
      return {nic,ok:false,slaves:[],error:shortenNicError(error.message)};
    }
  }
  const bus=await acquire(nic.name);
  try{
    const res=await bus.call({op:'scan'},timeout);
    const slaves=(res?.slaves||[]).map(s=>({...s,interfaceName:nic.name,interfaceDescription:nic.description}));
    return {nic,ok:true,slaves};
  }catch(error){
    return {nic,ok:false,slaves:[],error:shortenNicError(error.message)};
  }finally{
    await bus.release();
  }
}

export async function resolveEthercatInterface(cfg,{signal,listInterfaces=listHostInterfaces,probeInterface=probeNicSlaves}={}) {
  if(signal?.aborted)throw new Error('EtherCAT connection closed.');
  const requested=typeof cfg?.interfaceName==='string'?cfg.interfaceName.trim():'';
  const auto=isAutoInterface(requested);
  const allInterfaces=sortEthercatInterfaces(await listInterfaces());
  const candidates=selectCandidateInterfaces(allInterfaces);
  const explicitNic=!auto?allInterfaces.find(i=>i.name===requested):null;

  // Build ordered probe list: explicit host NIC first (if present), then remaining physical Ethernet NICs.
  const ordered=[];
  const seen=new Set();
  const pushNic=nic=>{if(nic&&!seen.has(nic.name)){seen.add(nic.name);ordered.push(nic);}};
  if(explicitNic)pushNic(explicitNic);
  for(const nic of candidates)pushNic(nic);

  if(!ordered.length){
    throw new Error('No physical Ethernet adapters detected on this Builder host. Connect an Ethernet adapter and verify Npcap is installed.');
  }

  // Fast path: if the user explicitly configured a NIC present on this host, check it first.
  const checked=[];
  if(explicitNic){
    const res=await probeInterface(explicitNic,signal,{allowOpenBus:true});
    checked.push(res);
    if(res.ok&&res.slaves.some(s=>matchesSlaveIdentity(s,cfg))){
      return {interfaceName:explicitNic.name,description:explicitNic.description,autoDetected:false,checked};
    }
  }

  // Auto-detect or fallback across all remaining physical Ethernet adapters.
  const matches=[];
  for(const nic of ordered){
    if(explicitNic&&nic.name===explicitNic.name)continue;
    if(signal?.aborted)throw new Error('EtherCAT connection closed.');
    const res=await probeInterface(nic,signal,{allowOpenBus:true});
    checked.push(res);
    if(res.ok&&res.slaves.some(s=>matchesSlaveIdentity(s,cfg))){
      matches.push(nic);
    }
  }

  if(matches.length===1){
    return {interfaceName:matches[0].name,description:matches[0].description,autoDetected:true,checked};
  }
  if(matches.length>1){
    const labels=matches.map(m=>m.description||m.name).join(', ');
    throw new Error(`Multiple EtherCAT adapters match Pos ${cfg.position} (Vendor ${cfg.vendorId}, Product ${cfg.productCode}, Rev ${cfg.revision}): ${labels}. Select a specific adapter.`);
  }

  const details=checked.map(r=>{
    const label=r.nic.description||r.nic.name;
    const reason=r.ok?formatSlaveSummary(r.slaves):(r.error||'no slaves replied');
    return `${label} (${reason})`;
  }).join('; ');
  const foundAtPos=checked.some(r=>r.ok&&r.slaves.some(s=>Number(s.position)===Number(cfg?.position)));
  if(foundAtPos){
    throw new Error(`Physical slave identity differs from saved model or revision (expected Pos ${cfg.position}, Vendor ${cfg.vendorId}, Product ${cfg.productCode}, Rev ${cfg.revision}). Checked: ${details}.`);
  }
  throw new Error(`No matching EtherCAT slave (Pos ${cfg.position}, Vendor ${cfg.vendorId}, Product ${cfg.productCode}, Rev ${cfg.revision}) found on any physical Ethernet adapter. Checked: ${details}.`);
}

export async function discoverEthercat({op,interfaceName,position,vendorId,productCode,revision}) {
  if(op==='interfaces'){
    return {interfaces:await listHostInterfaces()};
  }
  if(!['scan','auto-scan','directory'].includes(op))
    throw new Error('Unknown EtherCAT discovery operation.');

  const allInterfaces=await listHostInterfaces();
  const requested=typeof interfaceName==='string'?interfaceName.trim():'';
  const explicitNic=!isAutoInterface(requested)?allInterfaces.find(i=>i.name===requested):null;

  if(op==='auto-scan'||(op==='scan'&&!explicitNic)){
    const candidates=selectCandidateInterfaces(allInterfaces);
    if(!candidates.length)throw new Error('No physical Ethernet adapters detected on this Builder host.');
    const slaves=[];
    const scanned=[];
    for(const nic of candidates){
      const res=await probeNicSlaves(nic,undefined,{allowOpenBus:true});
      scanned.push({name:nic.name,description:nic.description,ok:res.ok,slaveCount:res.slaves.length,error:res.error||'',skipped:Boolean(res.skipped),reusedBus:Boolean(res.reusedBus)});
      if(res.ok)slaves.push(...res.slaves);
    }
    return {
      slaves,
      interfaces:allInterfaces,
      scanned,
      autoDetected:true,
      ...(requested&&!isAutoInterface(requested)?{fallbackFrom:requested}:{}),
    };
  }

  if(op==='scan'){
    if(buses.has(explicitNic.name))throw new Error('Disconnect all devices on this interface before discovery.');
    const bus=await acquire(explicitNic.name);
    try{
      const res=await bus.call({op:'scan',position,vendorId,productCode,revision},30000);
      const slaves=(res?.slaves||[]).map(s=>({...s,interfaceName:explicitNic.name,interfaceDescription:explicitNic.description}));
      return {slaves,interfaces:allInterfaces,scanned:[{name:explicitNic.name,description:explicitNic.description,ok:true,slaveCount:slaves.length,error:''}]};
    }finally{await bus.release();}
  }

  // op === 'directory'
  let targetIfname=explicitNic?.name;
  if(!targetIfname){
    const resolved=await resolveEthercatInterface({interfaceName:requested||'auto',position,vendorId,productCode,revision});
    targetIfname=resolved.interfaceName;
  }
  if(buses.has(targetIfname))throw new Error('Disconnect all devices on this interface before discovery.');
  const bus=await acquire(targetIfname);
  try{return await bus.call({op:'directory',position,vendorId,productCode,revision},120000);}
  finally{await bus.release();}
}

// Adapted from ethercat-controller/src/objects.js, with fixed-width and REAL32 checks.
const integers=/^(U?)INT(8|16|32)$/;
export function decodeEthercat(hex,type) {
  if(typeof hex!=='string'||!/^([0-9a-f]{2})*$/i.test(hex))throw new Error('Invalid EtherCAT wire bytes');
  const b=Buffer.from(hex,'hex'),m=integers.exec(type);
  if(m&&b.length===Number(m[2])/8)return m[1]?b.readUIntLE(0,b.length):b.readIntLE(0,b.length);
  if(type==='BOOL'&&b.length===1)return b[0]!==0;
  if(type==='REAL32'&&b.length===4)return b.readFloatLE();
  if(type==='STRING')return b.toString('utf8').replace(/\0+$/,'');
  throw new Error('Device value width differs from '+type);
}
export function encodeEthercat(value,type) {
  const m=integers.exec(type);
  if(m&&Number.isSafeInteger(value)){
    const b=Buffer.alloc(Number(m[2])/8);
    if(m[1])b.writeUIntLE(value,0,b.length);else b.writeIntLE(value,0,b.length);
    return b.toString('hex');
  }
  if(type==='BOOL'&&typeof value==='boolean')return value?'01':'00';
  if(type==='REAL32'&&Number.isFinite(value)&&Number.isFinite(Math.fround(value))){
    const b=Buffer.alloc(4);b.writeFloatLE(value);return b.toString('hex');
  }
  if(type==='STRING'&&typeof value==='string'&&Buffer.byteLength(value)<=128&&!value.includes('\0'))return Buffer.from(value).toString('hex');
  throw new Error('Enter a valid '+type+' value.');
}

export async function openEthercatDriver(device,mappings,receive,signal,openBus=acquire,resolveInterface=resolveEthercatInterface) {
  const rawCfg=device.driverConfig;
  let resolvedIfname=rawCfg.interfaceName;
  if(openBus===acquire||isAutoInterface(resolvedIfname)){
    const resolved=await resolveInterface(rawCfg,{signal});
    resolvedIfname=resolved.interfaceName;
  }
  const cfg={...rawCfg,interfaceName:resolvedIfname};
  const bus=await openBus(resolvedIfname);
  const owner=JSON.stringify([resolvedIfname,cfg.position]);
  const hasOutputs=mappings.some(m=>m.driverFields.area==='output'&&m.writeEnabled&&m.enabled!==false);
  if(hasOutputs&&outputOwners.has(owner)){await bus.release();throw new Error('This slave already has a connected PDO output owner.');}
  if(hasOutputs)outputOwners.add(owner);
  let closed=false,heartbeat,busy=false,closing,wroteOutput=false,lastActivity=0,inFlight=0;
  const close=()=>{
    if(closed)return closing;
    closed=true;clearInterval(heartbeat);signal?.removeEventListener('abort',close);
    closing=(async()=>{
      try{
        if(wroteOutput)await bus.call({...cfg,op:'release_outputs'},device.timeoutMs);
      }catch{/* Failed releases fault the native bus; the slave watchdog covers lost links. */}
      finally{if(hasOutputs)outputOwners.delete(owner);await bus.release();}
    })();
    return closing;
  };
  const call=async(op,fields,hex,timeout=Math.max(12000,device.timeoutMs*2))=>{
    if(closed||signal?.aborted)throw new Error('EtherCAT connection closed.');
    inFlight++;
    try{
      const res=await bus.call({...cfg,op,fields,hex},timeout);
      lastActivity=Date.now();
      return res;
    }finally{inFlight--;}
  };
  signal?.addEventListener('abort',close,{once:true});
  const fieldOf=m=>({...m.driverFields,wireType:m.driverFields.wireType??wireTypes[m.type]});
  const read=async m=>{
    const f=fieldOf(m);
    return convertValue(decodeEthercat(await call('read',f),f.wireType),m);
  };
  try {
    await call('check',undefined,undefined,Math.max(25000,device.timeoutMs));
    heartbeat=setInterval(async()=>{
      if(closed||busy||inFlight>0||Date.now()-lastActivity<2000)return;
      busy=true;
      try{await call('check');}catch{/* Poll reports device quality. */}finally{busy=false;}
    },1500);heartbeat.unref();
  } catch(error){await close();throw error;}
  return {close,async poll(){
    await call('check');
    for(const m of mappings){
      if(m.access==='write')continue;
      try{receive(m,await read(m));}catch(error){receive(m,undefined,error.message);}
    }
  },async write(m,value,authorize){
    if(!m.writeEnabled||m.access==='read'||m.enabled===false)throw new Error('EtherCAT point is read-only.');
    const f=fieldOf(m);
    if(!['BOOL','STRING'].includes(f.wireType)&&typeof value!=='number')throw new Error('Enter a numeric EtherCAT value.');
    const raw=typeof value==='number'?(value-m.offset)/m.scale:value;
    const hex=encodeEthercat(raw,f.wireType);
    await authorize();
    if(f.area==='output'||(f.area==='sdo'&&Number(f.index)===0x6040))wroteOutput=true;
    await call('write',f,hex);
    const result={acknowledged:true,requested:value};
    if(m.access==='write')return result;
    try{
      const actual=await read(m);receive(m,actual);
      return {...result,actual,verified:actual===convertValue(decodeEthercat(hex,f.wireType),m)};
    }catch(error){receive(m,undefined,error.message);return {...result,readbackError:error.message};}
  }};
}
