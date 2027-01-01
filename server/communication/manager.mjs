import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { convertValue, validateConfig } from './config.mjs';
import { modbusWriteWords, openDriver } from './drivers.mjs';
import { s7WriteValue } from './s7Values.mjs';
import { isSerialModbus, waitForSerialRelease } from './serialBus.mjs';
import {isOpcUaProtocol} from './nativeOpcUa.mjs';
import {matchesOpcUaNode, allowsOpcUaNodeWrite} from './opcUaNodeId.mjs';
import {dnp3PointKey} from './dnp3Driver.mjs';
import {eipPointKey} from './eipDriver.mjs';

const isAutoBrowseHostProtocol = p => p === 'dnp3-tcp' || p === 'dnp3-serial' || p === 'ethernet-ip';
const isExclusiveSerialProtocol = p => p === 'bacnet-mstp' || p === 'dnp3-serial';
const pointKeyForProtocol = (protocol, fields) =>
  (protocol === 'dnp3-tcp' || protocol === 'dnp3-serial') ? dnp3PointKey(fields) :
  protocol === 'ethernet-ip' ? eipPointKey(fields) : undefined;

function addDiscoveredDirectory(state, saved, mappings, result) {
  const protocol = state.device.protocol;
  const mapped = new Set(saved.map(mapping => pointKeyForProtocol(protocol, mapping.driverFields)).filter(Boolean));
  state.discoveredObjects = new Map();
  state.discoveryWarnings = result.warnings ?? [];
  state.published = [];
  for (const node of result.nodes ?? []) {
    const fields = node.driverFields;
    const key = pointKeyForProtocol(protocol, fields);
    if ((key && mapped.has(key)) || state.discoveredObjects.has(node.nodeId)) continue;
    const writable = Boolean(node.writable && node.writeEnabled !== false && ['write', 'read-write'].includes(node.access));
    const row = {
      nodeId: node.nodeId,
      name: node.displayName,
      type: node.type,
      access: node.access,
      writeEnabled: writable,
      driverFields: fields,
      ...(node.units ? { units: node.units } : {}),
      quality: node.readable ? 'waiting' : writable ? 'not-readable' : 'bad',
      error: node.error ?? '',
      ...(node.error ? { reason: node.error } : {}),
    };
    const mapping = {
      deviceId: state.device.id,
      type: node.type,
      scale: 1,
      offset: 0,
      driverFields: fields,
      access: node.access,
      writeEnabled: writable,
      previewRow: row,
    };
    state.discoveredObjects.set(node.nodeId, mapping);
    state.published.push(row);
    if (node.readable) mappings.push(mapping);
  }
}

export function bacnetPointKey(fields) {
  if (!Number.isInteger(fields?.objectType) || !Number.isInteger(fields?.objectInstance)) return undefined;
  return [fields.objectType,fields.objectInstance,fields.propertyId ?? 85].join(':');
}

function addBacnetDirectory(state, saved, mappings, result) {
  const mapped = new Set(saved.map(mapping => bacnetPointKey(mapping.driverFields)));
  state.bacnetObjects = new Map();
  state.discoveryWarnings = result.warnings ?? [];
  state.published = [];
  for (const node of result.nodes) {
    const fields = node.driverFields;
    const key = bacnetPointKey(fields);
    if ((key && mapped.has(key)) || state.bacnetObjects.has(node.nodeId)) continue;
    const row = {nodeId:node.nodeId, name:node.displayName, type:node.type, access:node.access,
      driverFields:fields, writeMode:node.writeMode, quality:node.readable ? 'waiting' : node.writable ? 'not-readable' : 'bad',
      error:node.error ?? '', ...(node.error ? {reason:node.error} : {})};
    const mapping = {deviceId:state.device.id,type:node.type,scale:1,offset:0,driverFields:fields,access:node.access,
      writeEnabled:!!(key && node.writable && node.commandable && node.writeMode==='priority'),
      bacnetWriteMode:node.writeMode,previewRow:row};
    state.bacnetObjects.set(node.nodeId,mapping);
    state.published.push(row);
    if (node.readable) mappings.push(mapping);
  }
}

export class CommunicationManager {
  constructor({ driverFactory = openDriver, now = Date.now, leaseMs = 45000, redundancyPolicy = null } = {}) {
    this.sessions = new Map(); this.driverFactory = driverFactory; this.now = now; this.leaseMs = leaseMs;
    this.redundancyPolicy = redundancyPolicy || null;
    this.events = new EventEmitter(); this.events.setMaxListeners(200);
    this.sweep = setInterval(() => this.expire(), 5000); this.sweep.unref?.();
  }
  setRedundancyPolicy(policy) {
    this.redundancyPolicy = policy || null;
  }
  canPollDevice(projectId, deviceId) {
    if (!this.redundancyPolicy || !this.redundancyPolicy.isEnabled?.()) return true;
    return Boolean(this.redundancyPolicy.canPollDevice(projectId, deviceId));
  }
  async assertWriteFence(projectId, deviceId, mappingId, fencingToken) {
    if (!this.redundancyPolicy || !this.redundancyPolicy.isEnabled?.()) return { ok: true };
    let res;
    try {
      res = await this.redundancyPolicy.assertWriteFence({ projectId, deviceId, mappingId, fencingToken });
    } catch (err) {
      if (err && typeof err === 'object') {
        if (!err.code) err.code = 'REDUNDANCY_WRITE_FENCED';
        if (!err.status) err.status = 409;
      }
      throw err;
    }
    if (res && res.ok === false) {
      const err = new Error(res.error || 'Write rejected by redundancy fencing policy.');
      err.code = 'REDUNDANCY_WRITE_FENCED';
      err.status = 409;
      if (res.ownerNodeId !== undefined) err.ownerNodeId = res.ownerNodeId;
      if (res.ownerBaseUrl !== undefined) err.ownerBaseUrl = res.ownerBaseUrl;
      throw err;
    }
    return res ?? { ok: true };
  }
  async reconcileOwnership(projectId = null) {
    const norm = p => (typeof p === 'string' ? p.replace(/^(ai-proj:|runtime:)/, '').trim() : '');
    const targetNorm = projectId ? norm(projectId) : '';
    let stopped = 0;
    let started = 0;
    const closingPromises = [];
    for (const session of this.sessions.values()) {
      if (projectId && session.projectId !== projectId && norm(session.projectId) !== targetNorm) continue;
      for (const [deviceId, state] of session.devices) {
        if (!state.desired) continue;
        const allowed = this.canPollDevice(session.projectId, deviceId);
        if (!allowed) {
          if (state.driver || state.timer || state.state !== 'standby') {
            const p = this.stopState(state, { preserveDesired: true, nextState: 'standby' });
            if (p && typeof p.then === 'function') {
              closingPromises.push(p.catch(() => {}));
            }
            this.emitUpdate(session, 'state', { deviceId, state: state.state });
            stopped++;
          }
        } else if (!state.driver && state.state === 'standby' && !state.closing) {
          state.state = 'connecting';
          state.error = '';
          state.failures = 0;
          this.emitUpdate(session, 'state', { deviceId, state: state.state });
          this.cycle(session, state);
          started++;
        }
      }
    }
    if (closingPromises.length > 0) {
      await Promise.allSettled(closingPromises);
    }
    return { stopped, started };
  }
  getHealthMetrics(projectId = null) {
    const norm = p => (typeof p === 'string' ? p.replace(/^(ai-proj:|runtime:)/, '').trim() : '');
    const targetNorm = projectId ? norm(projectId) : '';
    let configuredDeviceCount = 0;
    let connectedDeviceCount = 0;
    let desiredDeviceCount = 0;
    for (const session of this.sessions.values()) {
      if (projectId && session.projectId !== projectId && norm(session.projectId) !== targetNorm) continue;
      for (const [deviceId, state] of session.devices) {
        configuredDeviceCount++;
        const activelyDesired = Boolean(state.desired && state.state !== 'standby' && this.canPollDevice(session.projectId, deviceId));
        if (activelyDesired) {
          desiredDeviceCount++;
          if (state.state === 'connected') connectedDeviceCount++;
        }
      }
    }
    const plcReachabilityRatio = desiredDeviceCount === 0 ? null : connectedDeviceCount / desiredDeviceCount;
    return { configuredDeviceCount, connectedDeviceCount, desiredDeviceCount, plcReachabilityRatio };
  }
  emitUpdate(session, kind, detail = {}) {
    if (!session) return;
    this.events.emit('update', { sessionId: session.id, scope: session.scope, projectId: session.projectId, kind, ...detail });
  }
  configure(raw, lease, scope = '', projectId) {
    const config = validateConfig(raw), id = createHash('sha256').update(projectId ? JSON.stringify([scope,projectId,config]) : scope+JSON.stringify(config)).digest('hex');
    let session = this.sessions.get(id);
    if (!session) {
      if (this.sessions.size >= 64) throw new Error('Too many active communication configurations. Close unused projects.');
      session = { id, scope, projectId, config, leases: new Map(), devices: new Map(config.devices.map(device => [device.id, { device, desired: false, state: 'disconnected', error: '', failures: 0, generation: 0, queue: Promise.resolve(), driver: null, timer: null }])), tags: Object.create(null) };
      for(const state of session.devices.values())state.savedMappings=[];
      for(const mapping of config.mappings)session.devices.get(mapping.deviceId).savedMappings.push(mapping);
      this.sessions.set(id, session);
    }
    this.touch(session, lease); return this.snapshot(id);
  }
  get(id) { const session = this.sessions.get(id); if (!session) throw new Error('Communication session expired. Reopen Communication to configure it again.'); return session; }
  touch(session, lease) { if (typeof lease !== 'string' || !/^[\w-]{8,100}$/.test(lease)) throw new Error('Invalid communication lease.'); session.leases.set(lease, this.now()); }
  release(id, lease) { const session = this.sessions.get(id); if (!session) return; session.leases.delete(lease); if (!session.leases.size) this.remove(id); }
  expire() { for (const [id, session] of this.sessions) { for (const [lease, touched] of session.leases) if (this.now() - touched > this.leaseMs) session.leases.delete(lease); if (!session.leases.size) this.remove(id); } }
  stopState(state, { preserveDesired = false, nextState = 'disconnected' } = {}) {
    if (state.closing && !state.desired && !preserveDesired) return state.closing;
    const controller = state.controller, driver = state.driver;
    if (!preserveDesired) state.browseUnmapped = false;
    delete state.published;
    delete state.bacnetObjects;
    delete state.opcUaObjects;
    delete state.discoveredObjects;
    delete state.pollMappings;
    delete state.browseRetryAt;
    delete state.discoveryWarnings;
    delete state.identity;
    state.desired = preserveDesired ? Boolean(state.desired) : false; state.generation++; const stopGen = state.generation; clearTimeout(state.timer); state.timer = null;
    controller?.abort(); state.controller=null; state.driver = null; state.writeToken = undefined; state.error = '';
    if (isExclusiveSerialProtocol(state.device.protocol) && (controller || driver)) {
      state.state = 'disconnecting';
      state.auditTransition?.();
      const stopped = Promise.all([state.queue, Promise.resolve().then(() => driver?.close()), waitForSerialRelease(controller?.signal)])
        .then(() => {
          if (state.generation === stopGen && (!state.desired || preserveDesired)) { state.state = nextState; state.auditTransition?.(); }
        }, error => {
          if (state.generation === stopGen && (!state.desired || preserveDesired)) {
            state.controller = controller; // A late native close may still release this connection's claim.
            state.state = 'error'; state.error = String(error.message ?? error).slice(0, 300); state.auditTransition?.();
          }
          throw error;
        }).finally(() => { if (state.closing === stopped) state.closing = null; });
      state.closing = stopped;
      // Lease expiry does not await close. Observe its rejection on the device queue as well.
      state.queue = stopped.catch(() => {});
      return stopped;
    }
    if (isOpcUaProtocol(state.device.protocol) && driver) {
      const closed = Promise.race([
        Promise.resolve().then(() => driver.close()),
        new Promise(r => setTimeout(r, 2000)),
      ]).catch(() => {});
      state.state = nextState;
      state.auditTransition?.();
      return closed;
    }
    const closeResult = driver?.close();
    state.state = nextState; state.auditTransition?.();
    if (closeResult && typeof closeResult.then === 'function') {
      return Promise.race([
        closeResult.catch(() => {}),
        new Promise(r => { const t = setTimeout(r, 2000); t.unref?.(); }),
      ]);
    }
  }
  remove(id) { const session = this.sessions.get(id); if (!session) return; for (const state of session.devices.values()) this.stopState(state); this.sessions.delete(id); }
  close() { clearInterval(this.sweep); for (const id of [...this.sessions.keys()]) this.remove(id); }
  disconnect(id, deviceId) {
    const session = this.get(id);
    if (deviceId && !session.devices.has(deviceId)) throw new Error('Unknown device.');
    const closing = [];
    for (const [key, state] of session.devices) if (!deviceId || key === deviceId) {
      const stopped = this.stopState(state);
      if (stopped) closing.push(stopped);
    }
    if (closing.length) return Promise.all(closing).then(() => this.snapshot(id));
    return this.snapshot(id);
  }
  connect(id, deviceId, {browseUnmapped = false} = {}) {
    const session = this.get(id), state = session.devices.get(deviceId);
    if (!state) throw new Error('Unknown device.');
    if (state.closing) throw new Error('Wait for the serial port to finish disconnecting before reconnecting.');
    if (!state.desired && ['opc-ua','opc-ua-native','bacnet-mstp','dnp3-tcp','dnp3-serial','ethernet-ip'].includes(state.device.protocol)) {
      const unmapped = !session.config.mappings.some(m => m.deviceId === deviceId);
      if (unmapped && !browseUnmapped) throw new Error('Register readable tags or connect as Admin to browse published nodes.');
      // OPC UA devices that already have registered tags poll only their own tags instead of dumping unrelated unmapped nodes.
      state.browseUnmapped = isOpcUaProtocol(state.device.protocol) ? (unmapped && browseUnmapped) : browseUnmapped;
    }
    if ((state.device.protocol==='bacnet-mstp' || isAutoBrowseHostProtocol(state.device.protocol)) && browseUnmapped) state.browseUnmapped = true;
    if (!this.canPollDevice(session.projectId, deviceId)) {
      state.desired = true;
      state.state = 'standby';
      state.error = '';
      state.failures = 0;
      this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
      return { ...this.snapshot(id), standby: true };
    }
    if (!state.desired) { state.desired = true; state.state = 'connecting'; state.error = ''; state.failures = 0; this.cycle(session, state); }
    else if (state.state === 'standby' && !state.driver) { state.state = 'connecting'; state.error = ''; state.failures = 0; this.cycle(session, state); }
    return this.snapshot(id);
  }
  cycle(session, state) {
    if (!this.canPollDevice(session.projectId, state.device.id)) {
      if (state.desired) {
        this.stopState(state, { preserveDesired: true, nextState: 'standby' });
        this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
      }
      return;
    }
    const generation = state.generation;
    // A device has exactly one outstanding read, including after disconnect/reconnect.
    state.queue = state.queue.catch(() => {}).then(async () => {
      if (!state.desired || generation !== state.generation) return;
      if (!this.canPollDevice(session.projectId, state.device.id)) {
        this.stopState(state, { preserveDesired: true, nextState: 'standby' });
        this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
        return;
      }
      let delay = state.device.pollMs;
      const saved = state.savedMappings;
      const mappings = saved.filter(x => x.enabled!==false);
      state.pollReceivedGood = false;
      const receive = (mapping, value, error) => {
        if (!state.desired || generation !== state.generation) return;
        if (!error) state.pollReceivedGood = true;
        if (mapping.previewRow) {
          if (error && value === null) mapping.previewRow.value = null;
          Object.assign(mapping.previewRow, error
            ? {quality:'bad', error:String(error).slice(0,300)}
            : {value, quality:'good', timestamp:this.now(), error:mapping.previewRow.reason ?? ''});
          this.emitUpdate(session, 'tag', { deviceId: state.device.id, nodeId: mapping.previewRow.nodeId });
          return;
        }
        const previous = session.tags[mapping.tag];
        session.tags[mapping.tag] = error
          ? { ...previous, quality: 'bad', error: String(error).slice(0, 300) }
          : { value, quality: 'good', timestamp: this.now(), error: '' };
        this.emitUpdate(session, 'tag', { deviceId: state.device.id, tag: mapping.tag });
      };
      try {
        if (!state.driver) {
          state.controller=new AbortController();
          const driver = await this.driverFactory(state.device, mappings, receive,state.controller.signal);
          if (!state.desired || generation !== state.generation || !this.canPollDevice(session.projectId, state.device.id)) {
            if (isExclusiveSerialProtocol(state.device.protocol)) await driver.close(); else driver.close();
            if (state.desired && !this.canPollDevice(session.projectId, state.device.id)) {
              this.stopState(state, { preserveDesired: true, nextState: 'standby' });
              this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
            }
            return;
          }
          state.driver = driver;
          if (['siemens-s7','mqtt'].includes(state.device.protocol)) state.writeToken = randomUUID();
          if (state.device.protocol === 'bacnet-mstp' || isAutoBrowseHostProtocol(state.device.protocol)) state.pollMappings = mappings;
          else if (state.browseUnmapped) {
            const result = await driver.browse({includeArrays:true}).catch(error=>{
              if (!saved.length) throw error;
              return {nodes:[],warnings:[error.message]};
            });
            if (!state.desired || generation !== state.generation) return;
            if (result.identity) state.identity=result.identity;
            state.discoveryWarnings=result.warnings;
            if (!result.nodes.length && !saved.length) throw new Error(['No supported readable OPC UA nodes found.', ...result.warnings].join(' '));
            state.opcUaObjects = new Map();
            state.published = result.nodes.map(node => {
              const aliases=saved.filter(m=>matchesOpcUaNode(m.driverFields,node));
              const permitted=aliases.every(m=>allowsOpcUaNodeWrite(m,node));
              const access=permitted?node.access:'read';
              const row = {nodeId:node.nodeId, name:node.displayName, quality:'waiting',access,
                type:node.type,isArray:!!node.isArray,writeEnabled:permitted&&node.writeEnabled,
                ...(aliases.length?{mappingIds:aliases.map(m=>m.id)}:{})};
              const mapping = {deviceId:state.device.id, type:node.type, scale:1, offset:0, access,
                writeEnabled:row.writeEnabled, driverFields:node, previewRow:row};
              state.opcUaObjects.set(node.nodeId,mapping);
              if(!aliases.length)mappings.push(mapping);
              return row;
            });
          }
        }
        if (state.pollMappings && state.browseUnmapped && !state.bacnetObjects && !state.discoveredObjects && !(state.browseRetryAt > this.now())) {
          try {
            const result = await state.driver.browse();
            if (!state.desired || generation !== state.generation) return;
            state.identity = result.identity;
            if (state.device.protocol === 'bacnet-mstp') addBacnetDirectory(state,saved,state.pollMappings,result);
            else addDiscoveredDirectory(state,saved,state.pollMappings,result);
          } catch (error) {
            if (!state.desired || generation !== state.generation) return;
            if (!state.pollMappings.length) throw error;
            state.discoveryWarnings = [String(error.message ?? error)];
            state.published = [];
            state.browseRetryAt = this.now() + 30000;
          }
        }
        if (!this.canPollDevice(session.projectId, state.device.id)) {
          this.stopState(state, { preserveDesired: true, nextState: 'standby' });
          this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
          return;
        }
        await state.driver.poll({ shouldYield: () => Boolean(state.manualWritePending) });
        if(state.driver.published)state.published=state.driver.published();
        if (!state.desired || generation !== state.generation) return;
        const isOpcUaDev = isOpcUaProtocol(state.device.protocol);
        const writable = [...saved,...(state.bacnetObjects?.values() ?? []),...(state.opcUaObjects?.values() ?? []),...(state.discoveredObjects?.values() ?? [])]
          .filter(m => m.enabled!==false && (m.writeEnabled || (isOpcUaDev && m.access==='read-write')));
        if (['modbus-ascii','modbus-rtu','modbus-tcp','bacnet-mstp','dnp3-tcp','dnp3-serial','ethernet-ip','raw-tcp','opc-ua','opc-ua-native','slmp-tcp','ethercat'].includes(state.device.protocol) && writable.length) {
          // The open driver keeps its receive callback across multiple polls.
          state.manualWriteReady = isOpcUaProtocol(state.device.protocol) || state.pollReceivedGood || ((state.device.protocol === 'bacnet-mstp' || isAutoBrowseHostProtocol(state.device.protocol))
            ? writable.some(m => m.access === 'write') : mappings.every(m => m.access === 'write'));
          if (!state.manualWriteReady) state.writeToken = undefined;
          else if (!state.manualWritePending) state.writeToken ??= randomUUID();
        }
        state.state = 'connected'; state.error = ''; state.failures = 0; state.auditTransition?.();
        this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
        if (state.driver?.pushActive) delay = Math.max(delay, 2000);
      } catch (error) {
        if (!state.desired || generation !== state.generation) return;
        const driver = state.driver;
        state.driver = null; state.writeToken = undefined;
        if (state.opcUaObjects) { delete state.opcUaObjects; delete state.published; state.manualWriteReady = false; }
        if (state.discoveredObjects) { delete state.discoveredObjects; delete state.published; state.browseRetryAt = undefined; state.manualWriteReady = false; }
        if (isExclusiveSerialProtocol(state.device.protocol)) {
          state.bacnetObjects = undefined;
          state.browseRetryAt = undefined;
          state.manualWriteReady = false;
          try { await driver?.close(); }
          catch (closeError) { error = new Error(error.message + ' ' + closeError.message); }
          if (!state.desired || generation !== state.generation) return;
        } else driver?.close();
        state.failures++;
        state.state = 'retrying'; state.error = String(error.message ?? error).slice(0, 300); state.auditTransition?.();
        this.emitUpdate(session, 'state', { deviceId: state.device.id, state: state.state });
        delay = Math.min(15000, Math.max(1000, state.device.pollMs) * 2 ** Math.min(state.failures - 1, 4));
      } finally {
        if (state.desired && generation === state.generation && this.canPollDevice(session.projectId, state.device.id)) { state.timer = setTimeout(() => this.cycle(session, state), delay); state.timer.unref?.(); }
      }
    });
  }
  async publishMqtt(id,deviceId,topic,message,token,authorize){
    const session=this.get(id);
    const state=session.devices.get(deviceId);
    const fenceToken = this.redundancyPolicy?.getFencingToken?.(session.projectId, state?.device?.id ?? deviceId) || null;
    await this.assertWriteFence(session.projectId, deviceId, topic, fenceToken);
    if(state?.device.protocol!=='mqtt'||state.state!=='connected'||!state.desired||!state.driver)
      throw new Error('Connect the selected MQTT device before publishing.');
    if(!token||state.writeToken!==token)throw new Error('Publish session changed. Check the connection before sending again.');
    const driver=state.driver;
    state.writeToken=undefined;
    try{
      await authorize(state.device);
      await this.assertWriteFence(session.projectId, deviceId, topic, fenceToken);
      if(state.driver!==driver||!state.desired||state.state!=='connected')throw new Error('MQTT connection changed before publish.');
      await driver.publish(topic,message);
    }finally{
      if(state.driver===driver&&state.desired&&state.state==='connected')state.writeToken=randomUUID();
    }
  }
  async writeModbus(id, mappingId, value, writeToken, authorize) {
    return this.writeConfirmed('modbus',id,mappingId,value,writeToken,authorize);
  }
  async writeConfirmed(protocol,id,mappingId,value,writeToken,authorize,discovered,priority) {
    const session = this.get(id), saved = session.config.mappings.find(item => item.id === mappingId);
    const state = session.devices.get(discovered?.deviceId ?? saved?.deviceId);
    const opcUa = protocol === 'opc-ua';
    const bacnet = protocol==='bacnet-mstp';
    const raw=protocol==='raw-tcp';
    const slmp=protocol==='slmp-tcp';
    const ethercat=protocol==='ethercat';
    const autoHost=isAutoBrowseHostProtocol(protocol);
    const directory = opcUa ? state?.opcUaObjects : bacnet ? state?.bacnetObjects : autoHost ? state?.discoveredObjects : undefined;
    const mapping = (opcUa && saved) ? saved : (discovered ? directory?.get(discovered.nodeId) : saved);
    const matches=state&&(protocol==='modbus'?['modbus-ascii','modbus-rtu','modbus-tcp'].includes(state.device.protocol):
      opcUa?isOpcUaProtocol(state.device.protocol):(bacnet||raw||slmp||ethercat||autoHost)&&state.device.protocol===protocol);
    if (!mapping || !matches || discovered&&!bacnet&&!opcUa&&!autoHost) throw new Error('Unknown '+protocol+' tag mapping.');
    if (opcUa) {
      const isSavedWritable = Boolean(saved && mapping === saved && mapping.enabled !== false && mapping.access === 'read-write');
      const isDiscoveredWritable = Boolean(discovered && mapping !== saved && mapping.writeEnabled);
      if (!isSavedWritable && !isDiscoveredWritable) throw new Error('Select a writable OPC UA tag or discovered node.');
    }
    if(raw&&(!mapping.writeEnabled||!mapping.streamWrite||mapping.enabled===false))throw new Error('Select a writable Raw TCP frame.');
    if (bacnet && (!['read-write','write'].includes(mapping.access) || !mapping.writeEnabled || mapping.enabled===false)) throw new Error('Select a writable BACnet point.');
    if (autoHost && (!['read-write','write'].includes(mapping.access) || !mapping.writeEnabled || mapping.enabled===false || !state.driver?.write)) throw new Error('Select a writable '+protocol+' point.');
    if (ethercat && (!mapping.writeEnabled || mapping.enabled===false || !state.driver?.write)) throw new Error('Select a writable EtherCAT mapping.');
    if (slmp && (mapping.access!=='read-write' || !mapping.writeEnabled || mapping.enabled===false || !state.driver?.write)) throw new Error('Select a writable SLMP point.');
    if (typeof authorize !== 'function') throw new Error('A saved project write permission is required.');
    if (priority!==undefined) {
      if (!bacnet || mapping.bacnetWriteMode==='plain') throw new Error('This write does not accept a BACnet priority.');
      if (!Number.isInteger(priority)||priority<1||priority>16||priority===6) throw new Error('Choose a BACnet priority from 1 to 16, excluding reserved priority 6.');
    }
    const payload = bacnet||raw||opcUa||slmp||ethercat||autoHost ? value : modbusWriteWords(mapping,value);
    const fenceToken = this.redundancyPolicy?.getFencingToken?.(session.projectId, state.device.id) || null;
    await this.assertWriteFence(session.projectId, state.device.id, mapping.id ?? mappingId, fenceToken);
    const driver = state.driver, generation = state.generation;
    const connected = (requireCurrentSample = true) => {
      if (!driver || state.driver !== driver || !state.desired || state.state !== 'connected' || state.generation !== generation) {
        throw new Error('The device connection changed. Check its status before writing.');
      }
      if (!state.manualWriteReady) throw new Error('Wait for the device to complete a successful poll before writing.');
      const sample = mapping.previewRow ?? session.tags[mapping.tag];
      if (!opcUa && requireCurrentSample && mapping.access === 'read-write' && (sample?.quality !== 'good' || this.now() - sample.timestamp > state.device.staleMs)) {
        throw new Error('Wait for a good current reading before writing this tag.');
      }
    };
    connected();
    if (!writeToken || state.writeToken !== writeToken) throw new Error('This write confirmation has expired. Check the value and confirm again.');
    if (!opcUa) {
      state.writeToken = undefined; // Consume before yielding, including for overlapping requests.
      state.manualWritePending = true;
    }
    const previous=state.queue.catch(()=>{});
    // OPC UA is full-duplex/multiplexed with its own priority write lane; bypass per-device poll queue completely.
    // RTU has a shared wire arbiter. Enqueue at the next transaction boundary
    // instead of waiting for the entire current scan of this device.
    const bypassQueue = opcUa || isSerialModbus(state.device.protocol);
    const operation = (bypassQueue?Promise.resolve():previous).then(async () => {
      try {
        // A full BACnet poll may outlast staleMs in the queue. The driver's preflight reads
        // this particular Present_Value again before invoking the guarded send callback.
        connected(!bacnet);
        // Installed BACnet runtimes also read priority from the mapping. Scope the
        // selection to this command and keep the saved mapping for authorization.
        const commandMapping = priority === undefined ? mapping : {
          ...mapping, driverFields: {...mapping.driverFields, priority}
        };
        const result = await driver.write(commandMapping,payload,async () => {
          connected();
          await this.assertWriteFence(session.projectId, state.device.id, mapping.id ?? mappingId, fenceToken);
          await authorize(state.device,mapping);
          await this.assertWriteFence(session.projectId, state.device.id, mapping.id ?? mappingId, fenceToken);
          connected();
        },priority);
        if (opcUa && result.actual !== undefined && !mapping.driverFields?.isArray && mapping.previewRow?.mappingIds?.length) {
          const timestamp = this.now();
          for (const aliasId of mapping.previewRow.mappingIds) {
            const alias = state.savedMappings.find(m => m.id === aliasId);
            if (!alias) continue;
            try {
              session.tags[alias.tag] = { value: convertValue(result.actual, alias), quality: 'good', timestamp, error: '' };
            } catch {}
          }
        }
        if(raw && result.bytesSent===mapping.streamWrite.frameBytes){
          const timestamp=this.now();
          state.lastSent??=new Map();
          const sentEntries=payload!==null&&typeof payload==='object'&&!Array.isArray(payload)?Object.entries(payload):[[mapping.id,payload]];
          for(const [fieldId,fieldValue] of sentEntries)state.lastSent.set(fieldId,{value:fieldValue,timestamp});
        }
        if (priority !== undefined && result.priority !== priority) {
          const reported = result.priority === undefined ? 'no priority' : 'priority ' + result.priority;
          return {ok:true, ...result, verified:false, priorityVerified:false,
            readbackError:`The driver reported ${reported} for the command requested at priority ${priority}. Check the live value and priority slots.`};
        }
        return {ok:true,...result};
      } finally {
        if (!opcUa) {
          state.manualWritePending = false;
          if (state.driver === driver && state.desired && state.state === 'connected' && generation === state.generation && state.manualWriteReady) {
            state.writeToken = randomUUID();
          }
        }
      }
    });
    if (!opcUa) state.queue = Promise.all([previous,operation.catch(()=>{})]);
    return {...await operation,snapshot:this.snapshot(id)};
  }
  async writeS7(id, mappingId, value, writeToken, beforeWrite) {
    const session = this.get(id), mapping = session.config.mappings.find(item => item.id === mappingId);
    if (!mapping) throw new Error('Unknown S7 tag mapping.');
    if(mapping.enabled===false || mapping.access==='read')throw new Error('This mapping does not permit writes.');
    const state = session.devices.get(mapping.deviceId);
    if (state.device.protocol !== 'siemens-s7') throw new Error('Manual writes are supported only for the Siemens S7 option.');
    s7WriteValue(value, mapping);
    const fenceToken = this.redundancyPolicy?.getFencingToken?.(session.projectId, state.device.id) || null;
    await this.assertWriteFence(session.projectId, state.device.id, mapping.id ?? mappingId, fenceToken);
    const driver = state.driver, generation = state.generation;
    const check = () => {
      if (!driver || state.driver !== driver || !state.desired || state.state !== 'connected' || generation !== state.generation || !writeToken || writeToken !== state.writeToken) {
        throw new Error('S7 is disconnected or its connection changed. Wait for a good reading before writing again.');
      }
    };
    check();
    const operation = state.queue.catch(() => {}).then(async () => {
      check();
      if (beforeWrite) { await beforeWrite(); check(); }
      await this.assertWriteFence(session.projectId, state.device.id, mapping.id ?? mappingId, fenceToken);
      check();
      try {
        const result = await driver.write(mapping, value);
        check();
        return { ok: true, ...result, snapshot: this.snapshot(id) };
      } catch (error) {
        // Never retry a write. The existing reconnect loop may resume reads only.
        if (generation === state.generation && state.desired && state.driver === driver) {
          driver.close(); state.driver = null; state.writeToken = undefined;
          state.state = 'retrying'; state.error = String(error.message).slice(0, 300);
          for (const item of session.config.mappings.filter(item => item.deviceId === state.device.id)) {
            session.tags[item.tag] = { ...session.tags[item.tag], quality: 'bad', error: state.error };
          }
        }
        throw error;
      }
    });
    state.queue = operation.catch(() => {});
    return operation;
  }
  snapshot(id, scope, includePublished = false) {
    const session = this.get(id), tags = Object.create(null);
    if(scope&&session.scope!==scope)throw Object.assign(new Error('This communication session belongs to another project.'),{status:403});
    for (const mapping of session.config.mappings) {
      const state = session.devices.get(mapping.deviceId), sample = session.tags[mapping.tag] ?? { quality: 'waiting' };
      const lastSent=state.lastSent?.get(mapping.id);
      const command=lastSent?{lastSent}:{};
      const isPushSource = state.device.protocol === 'mqtt' || Boolean(state.driver?.pushActive);
      const quality = mapping.enabled===false || !state.desired ? 'disconnected' : state.state !== 'connected' ? ((state.state === 'connecting' || state.state === 'standby') ? 'waiting' : 'bad')
        : !isPushSource && sample.quality === 'good' && this.now() - sample.timestamp > state.device.staleMs ? 'stale' : sample.quality;
      if (mapping.access === 'write') {
        tags[mapping.tag] = {...command,quality:state.desired && mapping.enabled !== false ? 'not-readable' : 'disconnected',deviceId:mapping.deviceId,error:''};
        continue;
      }
      tags[mapping.tag] = { ...sample, ...command, quality, deviceId: mapping.deviceId, ...(state.device.protocol === 'generated' ? {source: 'test'} : {}), error: state.error || sample.error || '' };
    }
    return { ok: true, sessionId: id, live: [...session.devices.values()].some(x => x.desired), tags,
      devices: [...session.devices.values()].map(devState => {
        const { device, state, error, desired, failures, writeToken, driver, identity, discoveryWarnings } = devState;
        const published = state === 'connected' && driver?.published ? driver.published() : devState.published;
        if (published) devState.published = published;
        const isPushSource = device.protocol === 'mqtt' || Boolean(driver?.pushActive);
        return { id: device.id, name: device.name, protocol: device.protocol, state, error, desired, failures,
          ...(driver?.pushActive ? { opcUaSubscribed: true } : {}),
          ...(device.protocol === 'bacnet-mstp' ? {bacnetWritePriority:true} : {}),
          ...(includePublished && identity ? {identity} : {}),
          ...(includePublished && discoveryWarnings?.length ? {discoveryWarnings} : {}),
          ...(includePublished && published ? {published:published.map(row => ({...row, quality:state === 'retrying' ? 'bad'
            : !isPushSource && row.quality === 'good' && this.now() - row.timestamp > device.staleMs ? 'stale' : row.quality}))} : {}),
          ...(state === 'connected' && desired && writeToken ? {writeToken} : {}) };
      }) };
  }
}
