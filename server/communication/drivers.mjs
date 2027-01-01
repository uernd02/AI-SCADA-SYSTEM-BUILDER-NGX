import {getDriverPlugin} from './pluginRegistry.mjs';
import {acquireSerial,isSerialModbus,serialFrameGapMs} from './serialBus.mjs';
import {s7WriteValue as toRawWriteValue} from './s7Values.mjs';
import {openGeneratedDriver} from './generated.mjs';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { convertValue, decodeRegisters, registerCount, valueAt } from './config.mjs';

const readMethods={holding:'readHoldingRegisters',input:'readInputRegisters',coil:'readCoils',discrete:'readDiscreteInputs'};
const readPlans=new WeakMap();

// Only combine documented, contiguous addresses. Never cross a hole or function code.
function planModbusReads(mappings){
  const blocks=[];
  for(const mapping of [...mappings].sort((a,b)=>a.area.localeCompare(b.area)||a.address-b.address)){
    const previous=blocks.at(-1),count=registerCount(mapping);
    const limit=['coil','discrete'].includes(mapping.area)?2000:125;
    if(previous?.area===mapping.area && previous.address+previous.count===mapping.address && previous.count+count<=limit){
      previous.count+=count;
      previous.mappings.push(mapping);
    }else blocks.push({area:mapping.area,address:mapping.address,count,mappings:[mapping]});
  }
  return blocks;
}

function modbusPoller(device,mappings,receive,run,frameGapMs=0){
  // A reconnect to the same configuration retains learned device block limits.
  let plan=readPlans.get(device);
  if(!plan||plan.mappings.length!==mappings.length||mappings.some((m,i)=>m!==plan.mappings[i])){
    plan={mappings,blocks:planModbusReads(mappings)};
    readPlans.set(device,plan);
  }
  const blocks=plan.blocks;
  return async function poll(){
    let crcRetry=frameGapMs>0,crcFailures=0,received=false;
    for(let i=0;i<blocks.length;i++){
      const block=blocks[i];
      try{
        await run(async(client,cancelled)=>{
          if(cancelled()||!client.isOpen)throw new Error('Device connection closed.');
          try{
            const {data}=await client[readMethods[block.area]](block.address,block.count);
            if(data.length<block.count)throw new Error('Incomplete Modbus read response.');
            if(cancelled())throw new Error('Device disconnected.');
            for(const mapping of block.mappings){
              const offset=mapping.address-block.address;
              try{receive(mapping,decodeRegisters(data.slice(offset,offset+registerCount(mapping)),mapping));received=true;}
              catch(error){receive(mapping,undefined,error.message);}
            }
          }finally{if(frameGapMs)await new Promise(resolve=>setTimeout(resolve,frameGapMs));}
        },'read',5+(['coil','discrete'].includes(block.area)?Math.ceil(block.count/8):2*block.count));
      }catch(error){
        const timeout=/timed?\s*out/i.test(error.message);
        const invalidLength=/^(Incomplete Modbus read response|Data length error)/i.test(error.message);
        if(block.mappings.length>1 && (timeout||[1,2,3].includes(error.modbusCode)||invalidLength)){
          blocks.splice(i,1,...block.mappings.map(m=>({area:m.area,address:m.address,count:registerCount(m),mappings:[m]})));
          if(!timeout){i--;continue;}
        }else if(timeout&&blocks.length>1){
          // One silent address must not always prevent later tags from being read.
          blocks.push(...blocks.splice(i,1));
        }
        const badCrc=frameGapMs>0 && error.message==='CRC error';
        if(badCrc&&crcRetry){crcRetry=false;i--;continue;}
        for(const mapping of block.mappings)receive(mapping,undefined,error.message);
        if(timeout&&received)return;
        if(badCrc)crcFailures+=block.mappings.length;
        else if(error.modbusCode===undefined)throw error;
      }
    }
    if(crcFailures && crcFailures===mappings.length)throw new Error('CRC error');
  };
}

const registerWriters = {uint16:'writeUInt16BE',int16:'writeInt16BE',uint32:'writeUInt32BE',int32:'writeInt32BE',float32:'writeFloatBE',float64:'writeDoubleBE'};
const modbusWriteMethods = {5:'writeCoil',6:'writeRegister',15:'writeCoils',16:'writeRegisters'};

export function modbusWriteWords(mapping, value) {
  if (mapping.enabled === false || mapping.writeEnabled !== true || !['write','read-write'].includes(mapping.access)) {
    throw new Error('This mapping does not permit Modbus writes.');
  }
  if (value < mapping.writeMin || value > mapping.writeMax) throw new Error('Value is outside the approved engineering range.');
  const fc = mapping.writeFunctionCode;
  if (mapping.area === 'coil' && mapping.type === 'boolean' && [5,15].includes(fc)) return [toRawWriteValue(value,mapping)];
  if (mapping.area !== 'holding' || !Object.hasOwn(registerWriters,mapping.type) ||
      !(fc === 16 || fc === 6 && registerCount(mapping) === 1)) throw new Error('Unsupported Modbus write function for this mapping.');
  const bytes = Buffer.alloc(2 * registerCount(mapping));
  if (mapping.type === 'float64') {
    const raw = (value - mapping.offset) / mapping.scale;
    if (typeof value !== 'number' || !Number.isFinite(raw)) throw new Error('Enter a finite Float64 value within the scaled range.');
    bytes.writeDoubleBE(raw);
  } else bytes[registerWriters[mapping.type]](toRawWriteValue(value,mapping));
  if (mapping.byteOrder === 'BADC' || mapping.byteOrder === 'DCBA') bytes.swap16();
  const words = Array.from({length:bytes.length/2}, (_,i) => bytes.readUInt16BE(2*i));
  if (mapping.byteOrder === 'CDAB' || mapping.byteOrder === 'DCBA') words.reverse();
  return words;
}

async function writeModbus(client, mapping, words, receive, cancelled, frameGapMs, authorize) {
  await authorize();
  if (cancelled()) throw new Error('Device disconnected before write.');
  const fc = mapping.writeFunctionCode, address = mapping.address;
  const gap = () => new Promise(resolve => setTimeout(resolve, frameGapMs));
  try {
    // A reply may be lost after a device applies the value. Never retry a write.
    const ack = await client[modbusWriteMethods[fc]](address, fc < 15 ? words[0] : words);
    const echo = fc === 5 ? ack.state : fc === 6 ? ack.value : ack.length;
    if (ack.address !== address || echo !== (fc < 15 ? words[0] : words.length)) throw new Error('Modbus write acknowledgement does not match the request.');
  } catch (error) {
    if (error.modbusCode !== undefined) throw error;
    const message = 'Modbus write unconfirmed. Check the device value before issuing another write. ' + error.message;
    if (!cancelled() && mapping.access === 'read-write') receive(mapping,undefined,message);
    throw Object.assign(new Error(message),{writeUnconfirmed:true});
  } finally { await gap(); }
  const result = {acknowledged:true,verified:false};
  if (mapping.access === 'write') return result;
  try {
    if (cancelled()) throw new Error('Device disconnected before readback.');
    const response = mapping.area === 'coil' ? await client.readCoils(address,1) : await client.readHoldingRegisters(address,words.length);
    if (cancelled()) throw new Error('Device disconnected during readback.');
    if (response.data.length < words.length) throw new Error('Incomplete Modbus readback.');
    const actual = decodeRegisters(response.data,mapping);
    receive(mapping,actual);
    return {...result,actual,verified:words.every((word,i) => response.data[i] === word)};
  } catch (error) {
    if (!cancelled()) receive(mapping,undefined,error.message);
    return {...result,readbackError:String(error.message).slice(0,300)};
  } finally { await gap(); }
}

export async function openDriver(device, mappings, receive, signal, dependencies={}) {
  if(signal?.aborted)throw new Error('Connection cancelled.');
  if(device.protocol==='opc-ua-native' && device.protocolVersion==='1.0.0'){
    const {openOpcUaDriver}=await import(new URL('./opcUaDriver.mjs', import.meta.url).href);
    return openOpcUaDriver(device,mappings,receive,signal,true);
  }
  const plugin = getDriverPlugin(device.protocol, device.protocolVersion);
  if (plugin && device.protocol!=='modbus-ascii') {
    if (plugin.manifest.protocolId === 'ethercat') {
      const {openEthercatDriver} = await import('./ethercatDriver.mjs');
      return openEthercatDriver(device,mappings,receive,signal);
    }
    if (plugin.manifest.protocolId === 'bacnet-mstp') {
      const {openBacnetMstpDriver} = await import('./bacnetMstpDriver.mjs');
      return openBacnetMstpDriver(device, mappings, receive, signal, dependencies);
    }
    if (plugin.manifest.protocolId === 'dnp3-tcp') {
      const {openDnp3TcpDriver} = await import('./dnp3Driver.mjs');
      return openDnp3TcpDriver(device, mappings, receive, signal, dependencies);
    }
    if (plugin.manifest.protocolId === 'dnp3-serial') {
      const {openDnp3SerialDriver} = await import('./dnp3Driver.mjs');
      return openDnp3SerialDriver(device, mappings, receive, signal, dependencies);
    }
    if (plugin.manifest.protocolId === 'ethernet-ip') {
      const {openEthernetIpDriver} = await import('./eipDriver.mjs');
      return openEthernetIpDriver(device, mappings, receive, signal, dependencies);
    }
    if (plugin.manifest.protocolId === 'raw-tcp') {
      const {openRawTcpDriver} = await import(new URL('./rawTcpDriver.mjs', import.meta.url).href);
      return openRawTcpDriver(device, mappings, receive, signal);
    }
    if (plugin.manifest.protocolId === 'opc-ua') {
      const {openOpcUaDriver} = await import(new URL('./opcUaDriver.mjs', import.meta.url).href);
      return openOpcUaDriver(device, mappings, receive, signal, plugin.manifest.operations.includes('confirmed-write'));
    }
    const {openPluginDriver} = await import('./pluginDriver.mjs');
    return openPluginDriver(plugin, device, mappings, receive, signal, dependencies);
  }
  if(device.protocol==='generated')return openGeneratedDriver(device,mappings,receive,signal);
  if (device.protocol === 'siemens-s7') {
    const { openS7Driver } = await import('./s7Driver.mjs');
    return openS7Driver(device, mappings, receive, signal);
  }
  if (device.protocol === 'modbus-tcp' || device.protocol === 'modbus-rtu' || (device.protocol === 'modbus-ascii' && plugin)) {
    const ModbusRTU = dependencies.ModbusRTU ?? (await import('modbus-serial')).default;
    const readable = mappings.filter(mapping => mapping.access !== 'write');
    if(isSerialModbus(device.protocol)){
      const bus=await acquireSerial(device,ModbusRTU,signal);
      // RTU requires a silent interval after each reply, including between units on this bus.
      const frameGapMs=serialFrameGapMs(device);
      return {
        close:bus.close,
        poll:modbusPoller(device,readable,receive,bus.run,frameGapMs),
        write:(mapping,words,authorize)=>bus.run((client,cancelled)=>writeModbus(client,mapping,words,receive,cancelled,frameGapMs,authorize),'write')
      };
    }
    const client = new ModbusRTU();
    client.on('error', () => {});
    client.setTimeout(device.timeoutMs); client.setID(device.unitId);
    let expired = false, timer, cancelReject;
    const cancel=()=>{close();cancelReject?.(new Error('Connection cancelled.'));};
    const close = () => { expired = true; clearTimeout(timer); signal?.removeEventListener('abort',cancel); try { client.destroy(() => {}); } catch {} };
    signal?.addEventListener('abort',cancel,{once:true});
    try {
      await Promise.race([
        new Promise((_,reject)=>{cancelReject=reject;if(signal?.aborted)cancel();}),
        client.connectTCP(device.host, { port: device.port, timeout: device.timeoutMs }).then(() => { if (expired) { close(); throw new Error('Connection cancelled.'); } }),
        new Promise((_, reject) => { timer = setTimeout(() => { close(); reject(new Error('Device connection timed out.')); }, device.timeoutMs); })
      ]);
    } catch (error) { close(); throw error; }
    clearTimeout(timer);
    const cancelled = () => expired || !client.isOpen;
    return {
      close,
      poll: modbusPoller(device,readable,receive,task=>task(client,cancelled)),
      write: (mapping,words,authorize) => writeModbus(client,mapping,words,receive,cancelled,0,authorize)
    };
  }
  if (device.protocol === 'tcp-json') {
    const socket = net.createConnection({ host: device.host, port: device.port });
    const cancel=()=>socket.destroy(new Error('Connection cancelled.'));
    signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    socket.setEncoding('utf8');
    let buffer = '', pending, closed = false;
    const fail = error => { const task = pending; pending = undefined; if (task) { clearTimeout(task.timer); task.reject(error); } };
    socket.on('error', fail); socket.on('close', () => { signal?.removeEventListener('abort',cancel);closed = true; fail(new Error('TCP connection closed.')); });
    socket.on('data', bytes => {
      buffer += bytes.toString('utf8');
      if (Buffer.byteLength(buffer) > 1024 * 1024) { fail(new Error('TCP JSON message exceeds 1 MiB.')); socket.destroy(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); if (!line) continue;
        try {
          const message = JSON.parse(line), task = pending;
          if (!task || message.id !== task.id) continue;
          pending = undefined; clearTimeout(task.timer);
          if (message.error) task.reject(new Error(String(message.error).slice(0, 256))); else task.resolve(message.values);
        } catch { fail(new Error('Device sent invalid newline-delimited JSON.')); }
      }
    });
    await new Promise((resolve, reject) => {
      const done = error => { clearTimeout(timer); socket.off('error', onError); socket.off('connect', onConnect); if (error) { socket.destroy(); reject(error); } else resolve(); };
      const onError = error => done(error), onConnect = () => done();
      const timer = setTimeout(() => done(new Error('TCP connection timed out.')), device.timeoutMs);
      socket.once('connect', onConnect); socket.once('error', onError);
    });
    return { close() { closed = true; fail(new Error('Device disconnected.')); socket.destroy(); }, async poll() {
      if (closed) throw new Error('TCP connection closed.');
      const id = randomUUID();
      const values = await new Promise((resolve, reject) => {
        pending = { id, resolve, reject, timer: setTimeout(() => { fail(new Error('TCP read timed out.')); socket.destroy(); }, device.timeoutMs) };
        socket.write(JSON.stringify({ op: 'read', id, keys: mappings.map(x => x.path) }) + '\n');
      });
      for (const mapping of mappings) { try { receive(mapping, convertValue(valueAt(values, mapping.path), mapping)); } catch (error) { receive(mapping, undefined, error.message); } }
    } };
  }
  if (device.protocol !== 'mqtt') throw new Error('Driver version is not installed: ' + device.protocol);
  const {mqttDirectory,mqttPointerValue}=await import('./mqttTelemetry.mjs');
  const directory=device.topic?mqttDirectory():null;
  const { connect } = await import('mqtt');
  const password = device.passwordEnv ? process.env[device.passwordEnv] : undefined;
  if (device.passwordEnv && password === undefined) throw new Error(`Set ${device.passwordEnv} on the app server before connecting.`);
  const client = connect({ protocol: device.tls ? 'mqtts' : 'mqtt', hostname: device.host, port: device.port,
    username: device.username || undefined, password, clientId: 'ngx-' + randomUUID(), reconnectPeriod: 0, queueQoSZero: false, connectTimeout: device.timeoutMs, clean: true, rejectUnauthorized: true,
    properties: { maximumPacketSize: 1024 * 1024 } });
  const cancel=()=>client.end(true);
  signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
  let failure;
  client.on('error', error => { failure = error; });
  client.on('close', () => { signal?.removeEventListener('abort',cancel);failure ??= new Error('MQTT connection closed.'); });
  client.on('message', (topic, bytes) => {
    const matched=mappings.filter(mapping=>mapping.topic===topic);
    if(bytes.length>1024*1024){
      for(const mapping of matched)receive(mapping,undefined,'MQTT payload exceeds 1 MiB.');
      return;
    }
    const text=bytes.toString('utf8');
    let payload;
    try { payload=JSON.parse(text); } catch { payload=text; }
    directory?.observe(topic,payload);
    for (const mapping of matched) {
      try {
        const value=mapping.pathFormat==='pointer'?mqttPointerValue(payload,mapping.path):valueAt(payload,mapping.path);
        if (value === undefined && mapping.path && payload !== null && typeof payload === 'object') {
          continue;
        }
        receive(mapping, convertValue(value, mapping));
      } catch (error) { receive(mapping, undefined, error.message); }
    }
  });
  try {
    await new Promise((resolve, reject) => {
      const done = error => { clearTimeout(timer); client.off('connect', ready); client.off('error', failed);client.off('close',closed); if (error) reject(error); else resolve(); };
      const ready = () => done(), failed = error => done(error), closed=()=>done(new Error('MQTT connection closed.')), timer = setTimeout(() => done(new Error('MQTT connection timed out.')), device.timeoutMs);
      client.once('connect', ready); client.once('error', failed);client.once('close',closed);
    });
    const topics = [...new Set([device.topic,...mappings.map(x=>x.topic)].filter(Boolean))];
    if (topics.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MQTT subscribe timed out.')), device.timeoutMs);
      client.subscribe(topics, { qos: device.qos ?? 1 }, (error, grants) => { clearTimeout(timer); if (error || grants?.some(x => x.qos === 128)) reject(error ?? new Error('MQTT subscription rejected.')); else resolve(); });
    });
  } catch (error) { client.end(true); throw error; }
  async function publish(topic,message){
    if(failure||!client.connected||signal?.aborted)throw new Error('MQTT device disconnected.');
    await new Promise((resolve,reject)=>{
      const closed=()=>finish(new Error('MQTT connection closed during publish. Delivery is unknown.'));
      const finish=error=>{
        clearTimeout(timer);
        client.off('close',closed);
        if(error)reject(error);else resolve();
      };
      const timer=setTimeout(()=>finish(new Error('MQTT publish timed out. Delivery is unknown.')),device.timeoutMs);
      client.once('close',closed);
      try{client.publish(topic,message,{qos:0,retain:false},finish);}catch(error){finish(error);}
    });
  }
  return { published:directory?.points,publish,close() { client.end(true); }, async poll() { if (failure || !client.connected) throw failure ?? new Error('MQTT disconnected.'); } };
}
