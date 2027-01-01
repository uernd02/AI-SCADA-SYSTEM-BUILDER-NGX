import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readDriverZip,MAX_DRIVER_ARCHIVE} from './driverZip.mjs';
import {resolvePackage} from './contract.mjs';
import {driverFormat,driverError,ethercatEntry,modbusAsciiEntry,opcUaEntry,rawTcpEntry,bacnetMstpEntry,dnp3TcpEntry,dnp3SerialEntry,ethernetIpEntry} from './pluginManifest.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const utf8=new TextDecoder('utf-8',{fatal:true});
const badAbi=()=>driverError('Incompatible WebAssembly ABI. Expected fixed env.memory and i32 encode/decode functions.');
function reader(bytes){
  let pos=0;
  function n(){
    let value=0;
    for(let i=0;i<5&&pos<bytes.length;i++){
      const b=bytes[pos++];
      if(i===4&&b>15)break;
      value+=(b&127)*2**(7*i);
      if(b<128)return value;
    }
    throw badAbi();
  }
  function take(size){if(size>bytes.length-pos)throw badAbi();const out=bytes.subarray(pos,pos+size);pos+=size;return out;}
  return {n,take,name:()=>utf8.decode(take(n())),done:()=>pos===bytes.length};
}
// Read the declared ABI without instantiating a module or executing a start function.
async function checkCodec(bytes){
  if(bytes.length<8||bytes.length>1048576)throw badAbi();
  const wasm=reader(bytes.subarray(8)),types=[],funcs=[],exported=new Map();
  let memory=false;
  while(!wasm.done()){
    const id=wasm.n(),s=reader(wasm.take(wasm.n()));
    switch(id){
      case 1:{
        const count=s.n();if(count>4096)throw badAbi();
        for(let i=0;i<count;i++){
          if(s.n()!==0x60)throw badAbi();
          const args=s.take(s.n()),returns=s.take(s.n());
          types.push({args,returns});
        }
        break;
      }
      case 2:
        if(s.n()!==1||s.name()!=='env'||s.name()!=='memory'||s.n()!==2||s.n()!==1||s.n()!==4||s.n()!==4)throw badAbi();
        memory=true;break;
      case 3:{
        const count=s.n();if(count>16384)throw badAbi();
        for(let i=0;i<count;i++)funcs.push(s.n());break;
      }
      case 4:{
        const count=s.n();if(count>1)throw badAbi();
        if(count){
          if(s.n()!==0x70||s.n()!==1)throw badAbi();
          const min=s.n(),max=s.n();if(min>max||max>1024)throw badAbi();
        }
        break;
      }
      case 5:if(s.n()!==0)throw badAbi();break;
      case 7:{
        if(s.n()!==2)throw badAbi();
        for(let i=0;i<2;i++){const name=s.name();if(s.n()!==0)throw badAbi();exported.set(name,s.n());}
        break;
      }
      case 8:throw badAbi();
      default:continue;
    }
    if(!s.done())throw badAbi();
  }
  if(!memory)throw badAbi();
  for(const [name,arity] of [['encode',1],['decode',2]]){
    const t=types[funcs[exported.get(name)]];
    if(!t||!t.args.equals(Buffer.alloc(arity,127))||!t.returns.equals(Buffer.from([127])))throw badAbi();
  }
  try{await WebAssembly.compile(bytes);}catch{throw badAbi();}
}
export function decodeArchiveBase64(text){
  if(typeof text!=='string'||text.length>4*Math.ceil(MAX_DRIVER_ARCHIVE/3))throw driverError('Supply a driver ZIP up to 2 MiB.');
  const bytes=Buffer.from(text,'base64');
  if(!bytes.length||bytes.toString('base64')!==text)throw driverError('Invalid base64 driver archive.');
  return bytes;
}

async function trustedPublisher(name){
  const known=JSON.parse(await readFile(new URL('./trusted-publishers.json',import.meta.url),'utf8'));
  if(Object.hasOwn(known,name))return known[name];
  let extra;
  try{extra=JSON.parse(process.env.NGX_DRIVER_TRUSTED_PUBLISHERS||'{}');}catch{throw driverError('Invalid trusted publisher configuration.',503);}
  if(!extra||typeof extra!=='object'||Array.isArray(extra))throw driverError('Invalid trusted publisher configuration.',503);
  if(!Object.hasOwn(extra,name))throw driverError('Driver publisher is not trusted: '+name);
  return extra[name];
}

export async function verifyDriverArchive(archive,{publicKey}={}){
  const bytes=Buffer.from(archive);
  let files;
  try{files=readDriverZip(bytes);}catch{throw driverError('Invalid driver ZIP structure, size or checksum.');}
  const spec=files.get('manifest.json'),wasm=files.get('driver.wasm'),signature=files.get('signature.ed25519');
  if(!spec||!signature||signature.length!==64||spec.length>65536)throw driverError('A signed driver manifest is required.');
  let manifest;
  try{manifest=JSON.parse(utf8.decode(spec));}catch{throw driverError('Invalid UTF-8 driver manifest JSON.');}
  // This signed registration selects the existing host implementation and ships no executable.
  const builtinRegistration=manifest?.format==='ngx.protocol-package/v1' &&
    ['modbus-tcp','mqtt','siemens-s7'].includes(manifest.protocolId) && manifest.publisher==='ngx-'+manifest.protocolId;
  if(!builtinRegistration&&manifest?.format!==driverFormat)throw driverError('Incompatible driver manifest format.');
  const hostAdapter=[ethercatEntry,modbusAsciiEntry,opcUaEntry,rawTcpEntry,bacnetMstpEntry,dnp3TcpEntry,dnp3SerialEntry,ethernetIpEntry].includes(manifest.entry)||builtinRegistration;
  if(hostAdapter?files.size!==2:(files.size!==3||!wasm))throw driverError('Unexpected or missing driver archive entry.');
  let registration;
  if(builtinRegistration){
    const {publisher,...builtin}=manifest;
    registration=builtin;
  }
  const details=await resolvePackage(registration??manifest),pem=publicKey??await trustedPublisher(manifest.publisher);
  let key;
  try{if(typeof pem!=='string'||!pem.startsWith('-----BEGIN PUBLIC KEY-----'))throw Error();key=createPublicKey(pem);}catch{throw driverError('Invalid Ed25519 publisher public key.');}
  if(key.asymmetricKeyType!=='ed25519'||!verify(null,spec,key,signature))throw driverError('Driver publisher signature verification failed.');
  if(!hostAdapter){
    if(hash(wasm)!==manifest.wasmSha256)throw driverError('Driver WebAssembly digest does not match its signed manifest.');
    await checkCodec(wasm);
  }
  return {manifest,details,...(registration?{registration}:{}),wasm,archive:bytes,sha256:hash(bytes),publicKey:key.export({type:'spki',format:'pem'}),publicKeyFingerprint:hash(key.export({type:'spki',format:'der'})),signatureStatus:'verified'};
}
