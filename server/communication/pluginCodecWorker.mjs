import {parentPort,workerData} from 'node:worker_threads';

const limit=65535;
const memory=new WebAssembly.Memory({initial:4,maximum:4});
const bytes=new Uint8Array(memory.buffer);
const module=await WebAssembly.compile(workerData);
const imports=WebAssembly.Module.imports(module);
if(imports.length!==1||imports[0].module!=='env'||imports[0].name!=='memory'||imports[0].kind!=='memory'){
 throw new Error('Unsupported driver imports.');
}
const instance=await WebAssembly.instantiate(module,{env:{memory}});
const {encode,decode}=instance.exports;
if(typeof encode!=='function'||typeof decode!=='function')throw new Error('Invalid codec exports.');
const utf8=new TextDecoder('utf-8',{fatal:true});
parentPort.on('message',({args,reply})=>{
 try{
   if(args.length>limit||(reply&&reply.length>limit))throw new Error('Driver message exceeds 65535 bytes.');
   bytes.set(args,0);
   if(reply)bytes.set(reply,65536);
   const length=reply?decode(args.length,reply.length):encode(args.length);
   if(reply&&length===0){parentPort.postMessage({more:true});return;}
   if(!Number.isInteger(length)||length<=0||length>limit)throw new Error('Driver rejected request or response.');
   const output=bytes.subarray(131072,131072+length);
   if(reply){
     const value=JSON.parse(utf8.decode(output));
     if(!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value))throw new Error('Driver sample must be a finite scalar.');
     parentPort.postMessage({value});
   }else parentPort.postMessage({wire:output.slice()});
 }catch(error){parentPort.postMessage({error:String(error.message).slice(0,250)});}
});
parentPort.postMessage({ready:true});
