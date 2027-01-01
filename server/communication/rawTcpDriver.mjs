import {Socket,createServer} from 'node:net';
import {convertValue} from './config.mjs';
import {decodeRawPoint,maxPayload,rawFraming,rawPoint,rawCommandFrame} from './rawTcpProfile.mjs';

// TCP chunks can contain partial frames or several complete frames. Retain only
// the unfinished tail. The most recent complete stream frame feeds all its tags.
function frameReader(onFrame) {
  const storage = Buffer.allocUnsafe(maxPayload + 16);
  let used = 0;
  return function feed(chunk, spec, stream) {
    let completed;
    for (let cursor = 0; cursor < chunk.length;) {
      const previous = used;
      const count = Math.min(chunk.length-cursor, storage.length-used);
      if (!count) throw new Error('Raw TCP payload exceeds 65536 bytes.');
      chunk.copy(storage,used,cursor,cursor+count);
      used += count;
      cursor += count;
      let start = 0;
      while (start < used) {
        let size, header = 0, suffix = 0;
        if (spec.framing === 'fixed') size = spec.frameBytes;
        else if (spec.framing === 'length16be') {
          if (used-start < 2) break;
          size = storage.readUInt16BE(start);
          header = 2;
        } else {
          suffix = spec.delimiter.length;
          const search = Math.max(start,previous-suffix+1);
          const end = storage.subarray(0,used).indexOf(spec.delimiter,search);
          if (end < 0) {
            if (used-start > maxPayload+suffix-1) throw new Error('Raw TCP delimiter missing within frame limit.');
            break;
          }
          size = end-start;
          if (size > maxPayload) throw new Error('Raw TCP payload exceeds 65536 bytes.');
        }
        const next = start+header+size+suffix;
        if (next > used) break;
        if (!stream && (next !== used || cursor !== chunk.length)) throw new Error('Unexpected bytes after Raw TCP reply.');
        completed = storage.subarray(start+header,start+header+size);
        start = next;
      }
      // Complete before compaction or reuse of the backing storage.
      if (completed !== undefined) { onFrame(Buffer.from(completed)); completed = undefined; }
      if (start) { storage.copy(storage,0,start,used); used -= start; }
    }
  };
}

function acceptDevice(device,signal) {
  return new Promise((resolve,reject) => {
    const server = createServer({pauseOnConnect:true},socket => {
      if (socket.remoteAddress !== device.host || settled) { socket.destroy(); return; }
      finish();
      resolve(socket);
    });
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      server.close();
    };
    const fail = error => { if (!settled) { finish(); reject(error); } };
    const abort = () => fail(new Error('Raw TCP listener cancelled.'));
    const timer = setTimeout(() => fail(new Error('No connection from '+device.host+' at '+device.rawListenAddress+':'+device.port)),device.timeoutMs);
    server.on('error',fail);
    server.listen({host:device.rawListenAddress,port:device.port,exclusive:true,signal});
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) abort();
  });
}

async function openChannel(device, signal) {
  const socket = device.rawListenAddress ? await acceptDevice(device,signal) : new Socket();
  const stream = device.driverConfig.mode === 'receive';
  let spec = rawFraming(device.driverConfig), pending, latest, arrived = 0, failure;
  const onFrame = payload => {
    latest = payload;
    arrived = Date.now();
    pending?.ready();
  };
  const feed = frameReader(onFrame);
  function stop(error = new Error('Raw TCP connection closed.')) {
    if (failure) return;
    failure = error;
    signal?.removeEventListener('abort',abort);
    socket.destroy();
    pending?.fail(error);
  }
  const abort = () => stop(new Error('Raw TCP connection cancelled.'));
  function wait(start, label) {
    return new Promise((resolve,reject) => {
      if (failure) { reject(failure); return; }
      if (pending) { reject(new Error('Overlapping Raw TCP operations.')); return; }
      const timer = setTimeout(() => stop(new Error('Raw TCP '+label+' timed out.')),device.timeoutMs);
      const done = () => { clearTimeout(timer); pending = undefined; };
      pending = {ready:() => { done(); resolve(); }, fail:error => { done(); reject(error); }};
      try { start(); } catch (error) { stop(error); }
    });
  }
  signal?.addEventListener('abort',abort,{once:true});
  if (signal?.aborted) abort();
  socket.on('error',stop);
  socket.on('end',() => stop());
  socket.on('close',() => stop());
  socket.on('data',chunk => {
    try {
      if (!stream && !pending) throw new Error('Unexpected unsolicited Raw TCP data.');
      feed(chunk,spec,stream);
    } catch (error) { latest = undefined; stop(error); }
  });
  if (device.rawListenAddress) socket.resume();
  else await wait(() => socket.connect(device.port,device.host,() => pending?.ready()),'connect');
  return {close:stop, assertOpen() { if (failure) throw failure; }, async send(frame) {
    if(failure)throw failure;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>stop(new Error('Raw TCP command send timed out.')),device.timeoutMs);
      socket.write(frame,error=>{clearTimeout(timer);if(error)reject(error);else resolve();});
    });
  }, async read(point) {
    if (!stream) {
      spec = point.framing;
      await wait(() => socket.write(point.request),'read');
    } else if (latest === undefined || Date.now()-arrived > device.staleMs) {
      latest = undefined;
      await wait(() => {},'receive');
    }
    const payload = latest;
    latest = undefined;
    return payload;
  }};
}

export async function openRawTcpDriver(device, mappings, receive, signal) {
  const mode = device.driverConfig.mode;
  const groups = new Map();
  for (const mapping of mappings) {
    if (mapping.access === 'write') continue;
    const point = rawPoint(device.driverConfig,mapping);
    const key = point.request.toString('hex')+'/'+(point.framing.frameBytes ?? '');
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(point);
  }
  let channel = await openChannel(device,signal), closed = false;
  const sendBuffers = new Map();
  function close() { closed = true; channel?.close(); }
  return {close, async write(mapping,value,authorize) {
    if(closed||mode!=='receive'||!channel||!mapping.streamWrite||!mapping.writeEnabled)throw new Error('Raw TCP stream write is unavailable.');
    const groupId=mapping.streamWrite.groupId;
    const group=mappings.filter(m=>m.streamWrite?.groupId===groupId);
    const values=value!==null&&typeof value==='object'&&!Array.isArray(value)?value:{[mapping.id]:value};
    const frame=rawCommandFrame(group,values,sendBuffers.get(groupId));
    await authorize();
    if(closed||signal?.aborted)throw new Error('Raw TCP connection cancelled.');
    await channel.send(frame);
    sendBuffers.set(groupId,frame);
    return {bytesSent:frame.length,verified:false};
  }, async poll() {
    if (closed || signal?.aborted) throw new Error('Raw TCP connection cancelled.');
    if (!groups.size) { channel.assertOpen(); return; }
    for (const points of groups.values()) {
      try {
        channel ??= await openChannel(device,signal);
        if (closed || signal?.aborted) throw new Error('Raw TCP connection cancelled.');
        const payload = await channel.read(points[0]);
        const values = points.map(point => convertValue(decodeRawPoint(payload,point),point.mapping));
        points.forEach((point,i) => receive(point.mapping,values[i]));
        if (mode === 'request-per-connection') { channel.close(); channel = undefined; }
      } catch (error) {
        close();
        for (const point of points) receive(point.mapping,undefined,error.message);
        throw error;
      }
    }
  }};
}
