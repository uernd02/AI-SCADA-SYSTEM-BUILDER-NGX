// One physical RTU client per port. Each queued unit selects its own slave ID before reading.
export const portKey=port=>/^COM\d+$/i.test(port)?'COM'+Number(port.slice(3)):port;
const buses=new Map();
const exclusivePorts = new Map();
const releaseByConnection = new WeakMap();
export function claimExclusivePort(path, signal) {
  const key = portKey(path);
  if (buses.has(key) || exclusivePorts.has(key)) throw new Error('Serial port is already in use: ' + key);
  const owner = Symbol(key);
  exclusivePorts.set(key, owner);
  let notify;
  if (signal) releaseByConnection.set(signal, new Promise(resolve => { notify = resolve; }));
  return () => {
    if (exclusivePorts.get(key) === owner) exclusivePorts.delete(key);
    if (notify) { releaseByConnection.delete(signal); notify(); notify = undefined; }
  };
}
// An aborted native open may still acquire a handle after its JS caller has returned.
export async function waitForSerialRelease(signal) {
  const released = signal && releaseByConnection.get(signal);
  if (!released) return;
  let timer;
  try {
    await Promise.race([released, new Promise((_,reject) => {
      timer = setTimeout(() => reject(new Error('Serial port release timed out. Port ownership is still reserved.')), 8000);
    })]);
  } finally { clearTimeout(timer); }
}
function closePort(client,done){
 try{client.close(done);}catch{done();}
}
export const isSerialModbus=id=>id==='modbus-rtu'||id==='modbus-ascii';
const framing=d=>JSON.stringify([d.protocol,d.baudRate,d.parity,d.dataBits,d.stopBits]);

// Each job is one request, or one confirmed write with its atomic readback.
// After a silent unit, reserve bus time for responding units before another probe.
function dispatch(bus){
 if(bus.running)return;
 clearTimeout(bus.wake);
 if(!bus.pending.length)return;
 const wait=bus.probeAfter-Date.now();
 const eligible=job=>job.kind!=='read'||wait<=0||!bus.responding.size||!bus.failures.has(job.unit);
 let index=bus.lastKind==='write'?bus.pending.findIndex(job=>job.kind!=='write'&&eligible(job)):bus.pending.findIndex(job=>job.kind==='write');
 if(index<0&&Date.now()<bus.sliceEnd)index=bus.pending.findIndex(job=>job.unit===bus.lastUnit&&eligible(job));
 if(index<0)index=bus.pending.findIndex(eligible);
 if(index<0){bus.wake=setTimeout(()=>dispatch(bus),wait);return;}
 const [job]=bus.pending.splice(index,1);
 bus.running=true;
 bus.lastKind=job.kind;
 const switched=bus.lastUnit!=null&&bus.lastUnit!==job.unit;
 if(bus.lastUnit!==job.unit)bus.sliceEnd=Date.now()+Math.min(250,job.freshnessMs/(2*Math.max(1,bus.units.size)));
 bus.lastUnit=job.unit;
 const start=Date.now();
 Promise.resolve().then(job.execute).then(value=>{
   if(job.kind==='read'&&!job.cancelled()){
     bus.failures.delete(job.unit);bus.responding.add(job.unit);
     const elapsed=Date.now()-start;
     bus.readMs=Math.max(elapsed,bus.readMs*0.95);
     bus.unitMs.set(job.unit,Math.max(elapsed,(bus.unitMs.get(job.unit)||0)*0.95));
   }
   job.resolve(value);
 },error=>{
   if(job.kind==='read'&&!job.cancelled()&&/timed?\s*out/i.test(error.message)){
     const wasResponding=bus.responding.delete(job.unit);
     bus.failures.set(job.unit,(bus.failures.get(job.unit)||0)+1);
     const completed=Date.now();
     if(bus.probeAfter<=completed)bus.probeAfter=completed+2*Math.max(1,completed-start);
     if(switched&&wasResponding)bus.turnaroundMs=Math.min(4*job.frameGap,Math.max(job.frameGap*2,bus.turnaroundMs*2));
   }
   job.reject(error);
 }).finally(()=>{bus.running=false;dispatch(bus);});
}
export function serialFrameGapMs(device){
 const bitsPerChar=1+device.dataBits+(device.parity==='none'?0:1)+device.stopBits;
 return device.baudRate>19200?2:Math.ceil(3500*bitsPerChar/device.baudRate);
}
export async function acquireSerial(device,ModbusRTU,signal,{diagnostic=false}={}){
 const key=portKey(device.serialPath),signature=framing(device);
 if(exclusivePorts.has(key))throw new Error('Serial port is already in use: '+key);
 // A short diagnostic holds the port open while sharing the same transaction queue.
 const owner=diagnostic?Symbol('serial diagnostic'):device.unitId;
 let bus=buses.get(key);
 if(bus?.closing){await bus.closing;return acquireSerial(device,ModbusRTU,signal,{diagnostic});}
 if(bus&&(bus.signature!==signature||bus.units.has(owner)))throw new Error('Serial framing or unit conflicts with the active bus.');
 if(!bus){
   const client=new ModbusRTU();client.on('error',()=>{});
   bus={client,signature,units:new Set(),pending:[],responding:new Set(),failures:new Map(),unitMs:new Map(),probeAfter:0,
     nextLongProbe:0,lastLongProbe:new Map(),
     readMs:0,turnaroundMs:0,lastUnit:null,running:false,closed:false};
   buses.set(key,bus);
   const opening=bus;
   let timer;
   const open=device.protocol==='modbus-ascii'?'connectAsciiSerial':'connectRTUBuffered';
   const connect=Promise.resolve().then(()=>client[open](device.serialPath,{baudRate:device.baudRate,parity:device.parity,dataBits:device.dataBits,stopBits:device.stopBits})).then(()=>{
     if(opening.closed){closePort(client,()=>{});throw new Error('Serial connection cancelled.');}
   });
   bus.ready=Promise.race([connect,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Serial connection timed out.')),device.timeoutMs);})]).finally(()=>clearTimeout(timer));
 }
 bus.units.add(owner);let released=false;
 function close(){
   if(released)return;released=true;signal?.removeEventListener('abort',close);bus.units.delete(owner);
   if(!diagnostic)bus.responding.delete(device.unitId);
   bus.pending=bus.pending.filter(job=>{
     if(job.owner!==owner)return true;
     job.reject(new Error('Serial connection closed.'));
     return false;
   });
   dispatch(bus);
   if(!bus.units.size){
     bus.closed=true;
     // RTUBufferedPort implements close. ModbusRTU.destroy() leaves its serial handle open.
     bus.closing=bus.client.isOpen?new Promise(resolve=>closePort(bus.client,resolve)):Promise.resolve();
     bus.closing.then(()=>{if(buses.get(key)===bus)buses.delete(key);});
     return bus.closing;
   }
 }
 signal?.addEventListener('abort',close,{once:true});
 if(signal?.aborted)close();
 try{
   await bus.ready;
   if(released)throw new Error('Serial connection cancelled.');
   if(!bus.client.isOpen)throw new Error('Serial connection closed.');
 }
 catch(e){close();throw e;}
 return {close,run(task,kind=diagnostic?'diagnostic':'read',responseBytes=0){
   if(released)return Promise.reject(new Error('Serial connection closed.'));
   return new Promise((resolve,reject)=>{
     const cancelled=()=>released||bus.closed;
     const frameGap=serialFrameGapMs(device);
     bus.pending.push({owner,unit:device.unitId,kind,resolve,reject,cancelled,frameGap,freshnessMs:device.staleMs??10000,async execute(){
       if(bus.lastCompletedUnit!=null && bus.lastCompletedUnit!==device.unitId && bus.turnaroundMs){
         const remaining=bus.turnaroundMs-(Date.now()-bus.completedAt);
         if(remaining>0)await new Promise(r=>setTimeout(r,remaining));
       }
       if(cancelled()||!bus.client.isOpen)throw new Error('Serial connection closed.');
       const failures=bus.failures.get(device.unitId)||0;
       // A series of full timeouts can consume an entire freshness window. Share
       // the long-probe budget across silent units while healthy slaves are active.
       const bits=1+device.dataBits+device.stopBits+(device.parity==='none'?0:1);
       const bytes=8+responseBytes;
       const wireMs=(device.protocol==='modbus-ascii'?2*bytes+2:bytes)*bits*1000/device.baudRate;
       const latency=bus.unitMs.get(device.unitId)??bus.readMs;
       let timeout=device.timeoutMs;
       if(kind==='read'&&bus.responding.size&&bus.units.size>1&&latency>0){
         timeout=Math.min(timeout,Math.ceil(Math.max(250,4*(wireMs+latency))));
         const now=Date.now(),interval=Math.max(device.timeoutMs*5,device.staleMs??10000);
         if(failures&&now>=bus.nextLongProbe&&now-(bus.lastLongProbe.get(device.unitId)??0)>=interval*Math.max(1,bus.failures.size)){
           timeout=device.timeoutMs;bus.nextLongProbe=now+interval;
           bus.lastLongProbe.set(device.unitId,now);
         }
       }
       bus.client.setID(device.unitId);bus.client.setTimeout(timeout);
       try{return await task(bus.client,cancelled);}
       finally{bus.lastCompletedUnit=device.unitId;bus.completedAt=Date.now();}
     }});
     dispatch(bus);
   });
 }};
}
