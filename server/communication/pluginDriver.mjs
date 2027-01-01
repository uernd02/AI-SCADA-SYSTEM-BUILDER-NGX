import {Worker} from 'node:worker_threads';
import net from 'node:net';
import {convertValue} from './config.mjs';
import {canWriteSlmp,slmpWriteRequest} from './slmpWrite.mjs';

let activeWorkers=0;
function startCodec(wasm){
 const maxWorkers=Number(process.env.NGX_MAX_PLUGIN_WORKERS||0);
 if(maxWorkers>0&&activeWorkers>=maxWorkers)throw new Error('Too many active plugin devices.');
 const worker=new Worker(new URL('./pluginCodecWorker.mjs',import.meta.url),{workerData:wasm,execArgv:[],
   resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8,stackSizeMb:2}});
 activeWorkers++;
 let pending,error;
 function finish(reply){
   if(!pending)return;
   const task=pending;pending=undefined;clearTimeout(task.timer);
   if(error||reply?.error)task.reject(error||new Error(reply.error));else task.resolve(reply);
 }
 function stop(reason=new Error('Driver stopped.')){
   if(error)return;
   error=reason;finish();void worker.terminate().catch(()=>{});
 }
 function wait(ms){
   return new Promise((resolve,reject)=>{
     if(error){reject(error);return;}
     if(pending){reject(new Error('Overlapping codec calls.'));return;}
     const timer=setTimeout(()=>stop(new Error('Driver codec timed out.')),ms);
     pending={resolve,reject,timer};
   });
 }
 worker.on('message',finish);worker.on('error',stop);
 worker.once('exit',()=>{activeWorkers--;stop(new Error('Driver codec exited.'));});
 return {ready:wait(5000),stop,call(payload){
   const reply=wait(1000);
   if(!error){try{worker.postMessage(payload);}catch(e){stop(e);}}
   return reply;
 }};
}

async function openChannel(manifest,device,signal,dependencies){
 const serial=manifest.transport==='serial';let stream;
 if(serial){
   const SerialPort=dependencies.SerialPort??(await import('serialport')).SerialPort;
   stream=new SerialPort({path:device.serialPath,baudRate:device.baudRate,parity:device.parity,dataBits:device.dataBits,stopBits:device.stopBits,autoOpen:false,lock:true});
 }else stream=new net.Socket();
 let pending,failed,opening,ended=false;
 function closePort(){
   if(serial){if(stream.isOpen&&!stream.closing)stream.close(()=>{});}else stream.destroy();
 }
 function stop(error=new Error('Device disconnected.')){
   if(failed)return;
   failed=error;signal?.removeEventListener('abort',abort);opening?.(error);pending?.finish(error);closePort();
 }
 const abort=()=>stop(new Error('Connection cancelled.'));
 signal?.addEventListener('abort',abort,{once:true});
 stream.on('error',stop);
 const onEnd=()=>{
   ended=true;
   // A peer can finish after its final packet while the worker is decoding it.
   if(!pending?.decoding())stop(new Error('Device connection closed.'));
 };
 stream.on('end',onEnd);stream.on('close',onEnd);
 stream.on('data',chunk=>{
   if(!pending){stop(new Error('Device sent an unsolicited frame.'));return;}
   pending.receive(chunk);
 });
 await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>stop(new Error('Device connection timed out.')),device.timeoutMs);
   opening=error=>{clearTimeout(timer);opening=undefined;if(error)reject(error);else resolve();};
   if(signal?.aborted){abort();return;}
   try{
     if(serial)stream.open(error=>{if(error)stop(error);else if(failed)closePort();else opening?.();});
     else stream.connect({host:device.host,port:device.port},()=>opening?.());
   }catch(error){stop(error);}
 });
 const assertOpen=()=>{if(failed||ended)throw failed??new Error('Device connection closed.');};
 return {stop,assertOpen,exchange(wire,decode){
   if(failed)return Promise.reject(failed);
   if(pending)return Promise.reject(new Error('Overlapping plugin reads.'));
   return new Promise((resolve,reject)=>{
     const chunks=[];let size=0,decoding=false;
     const timer=setTimeout(()=>stop(new Error('Device read timed out.')),device.timeoutMs);
     const finish=(error,value)=>{clearTimeout(timer);pending=undefined;if(error)reject(error);else resolve(value);};
     async function inspect(){
       if(decoding)return;
       decoding=true;
       try{
         while(!failed){
           const snapshotSize=size;
           const result=await decode(Buffer.concat(chunks,snapshotSize));
           if(failed)return;
           if(!result.more){
             if(size!==snapshotSize)throw new Error('Device sent unexpected trailing data.');
             finish(null,result.value);return;
           }
           if(size===snapshotSize){if(ended)throw new Error('Device closed with an incomplete frame.');return;}
         }
       }catch(error){stop(error);}finally{decoding=false;}
     }
     pending={finish,decoding:()=>decoding,receive(chunk){
       size+=chunk.length;
       if(size>65535){stop(new Error('Device frame exceeds 65535 bytes.'));return;}
       chunks.push(chunk);void inspect();
     }};
     try{stream.write(wire,error=>{if(error)stop(error);});}catch(error){stop(error);}
   });
 }};
}

export async function openPluginDriver(plugin,device,mappings,receive,signal,dependencies={}){
 if(signal?.aborted)throw new Error('Connection cancelled.');
 const codec=startCodec(plugin.wasm);let channel,closed=false,sequence=0;
 function close(){
   if(closed)return;
   closed=true;signal?.removeEventListener('abort',close);channel?.stop();codec.stop();
 }
 signal?.addEventListener('abort',close,{once:true});
 try{
   await codec.ready;if(closed)throw new Error('Connection cancelled.');
   channel=await openChannel(plugin.manifest,device,signal,dependencies);
   if(closed){channel.stop();throw new Error('Connection cancelled.');}
 }catch(error){close();throw error;}
 async function read(mapping){
   sequence=(sequence+1)&0xffff;
   const args=Buffer.from(JSON.stringify({device:device.driverConfig,mapping:mapping.driverFields,type:mapping.type,sequence}));
   if(args.length>65535)throw new Error('Driver parameters exceed 65535 bytes.');
   const {wire}=await codec.call({args});
   const raw=await channel.exchange(wire,reply=>codec.call({args,reply}));
   if(closed)throw new Error('Connection cancelled.');
   if(mapping.type==='boolean'?typeof raw!=='boolean':mapping.type==='string'?typeof raw!=='string':!Number.isFinite(raw))throw new Error('Driver response does not match the mapped data type.');
   return raw;
 }
 const driver={close,async poll(){
   channel.assertOpen();
   for(const mapping of mappings){
     channel.assertOpen();
     if(closed)throw new Error('Connection cancelled.');
     try{
       receive(mapping,convertValue(await read(mapping),mapping));
     }catch(error){
       if(!closed)receive(mapping,undefined,error.message);
       close();throw error;
     }
   }
 }};
 if(canWriteSlmp(device))driver.write=async (mapping,value,authorize)=>{
   sequence=(sequence+1)&0xffff;
   const command=slmpWriteRequest(device,mapping,value,sequence);
   await authorize();
   channel.assertOpen();
   try{await channel.exchange(command.wire,command.decode);}
   catch(error){
     if(error.slmpEndCode!==undefined)throw error;
     const message='SLMP write unconfirmed. Check the PLC value before writing again. '+error.message;
     if(!closed)receive(mapping,undefined,message);
     throw Object.assign(new Error(message),{writeUnconfirmed:true});
   }
   try{
     const raw=await read(mapping),actual=convertValue(raw,mapping);
     receive(mapping,actual);
     return {acknowledged:true,verified:raw===command.raw,actual};
   }catch(error){
     if(!closed)receive(mapping,undefined,error.message);
     return {acknowledged:true,verified:false,readbackError:String(error.message).slice(0,300)};
   }
 };
 return driver;
}
