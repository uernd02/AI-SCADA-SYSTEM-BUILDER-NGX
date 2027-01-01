import {validateMqttPublish} from './mqttTelemetry.mjs';
import {previewMappingFile} from './mappingImport.mjs';
import {modbusWriteAllowed,registryRevision,slmpWriteAllowed} from './registry.mjs';
import {isBuiltinProtocol} from '../protocol-packages/contract.mjs';
import {listDriverPlugins} from './pluginRegistry.mjs';
import {acquireSerial,isSerialModbus,portKey,serialFrameGapMs} from './serialBus.mjs';
import {events} from '../eventStore.mjs';
import {allowedCommunication,allowedSnapshot,canDevice,deny,restricted} from '../auth/dataAccess.mjs';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readJsonRequest } from '../readJsonRequest.mjs';
import { bacnetPointKey, CommunicationManager } from './manager.mjs';
import { dnp3PointKey } from './dnp3Driver.mjs';
import { eipPointKey } from './eipDriver.mjs';
import { registerCount, validateConfig, validateDevice } from './config.mjs';
import { openDriver } from './drivers.mjs';
import {nativeOpcUa,isOpcUaProtocol} from './nativeOpcUa.mjs';
import {matchesOpcUaNode, allowsOpcUaNodeWrite} from './opcUaNodeId.mjs';

export async function pingDevice(device, execute = promisify(execFile), platform = process.platform) {
  if (!device.host) throw new Error('Ping is available for Ethernet devices. Serial devices use Read Test.');
  const args = platform === 'win32' ? ['-n', '1', '-w', String(device.timeoutMs), device.host] : ['-c', '1', '-W', String(Math.ceil(device.timeoutMs / 1000)), device.host];
  try {
    const result = await execute('ping', args, { shell: false, windowsHide: true, timeout: device.timeoutMs + 1500, maxBuffer: 16384 });
    const output = String(result.stdout ?? '').slice(0, 3000);
    return { ok: true, passed: /ttl[=:]/i.test(output), test: 'ping', detail: output || 'No ICMP reply received.' };
  } catch (error) {
    return { ok: true, passed: false, test: 'ping', detail: error.code === 'ENOENT' ? 'The operating system ping command is not installed. Use Port Test and Read Test.' : String(error.stdout || error.stderr || error.message).slice(0, 3000) };
  }
}
export function testPort(device) {
  if (device.rawListenAddress) throw new Error('Use Read Test or Connect to wait for the device at the configured PC port.');
  if (!device.host) throw new Error('Port Test is available for Ethernet devices.');
  return new Promise(resolve => {
    const start = Date.now(), socket = net.createConnection({ host: device.host, port: device.port }); let done = false;
    const finish = (passed, detail) => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve({ ok: true, test: 'port', passed, detail, elapsedMs: Date.now() - start }); };
    const timer = setTimeout(() => finish(false, 'TCP connection timed out.'), device.timeoutMs);
    socket.once('connect', () => finish(true, `TCP connection accepted by ${device.host}:${device.port}.`));
    socket.once('error', error => finish(false, error.message));
  });
}
export async function readTest(config, mappingId) {
  const mapping = config.mappings.find(x => x.id === mappingId);
  if (!mapping) throw new Error('Register a tag and select it for Read Test.');
  if (mapping.access === 'write') throw new Error('This tag is write-only and does not support Read Test.');
  const device = config.devices.find(x => x.id === mapping.deviceId); let driver, sample;
  try {
    driver = await openDriver(device, [mapping], (_mapping, value, error) => { sample = { value, error }; });
    await driver.poll();
    const deadline = Date.now() + device.timeoutMs;
    while (!sample && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    return { ok: true, test: 'read', passed: !!sample && !sample.error, value: sample?.value,
      detail: sample?.error || (sample ? `${mapping.tag} = ${String(sample.value)}` : 'No mapped data received before timeout.') };
  } catch (error) { return { ok: true, test: 'read', passed: false, detail: String(error.message).slice(0, 300) }; }
  finally { if (device.protocol === 'bacnet-mstp' || device.protocol === 'dnp3-serial') await driver?.close(); else driver?.close(); }
}
export async function testSerial(device, mappings, test, ModbusClient) {
  const start = Date.now();
  const unit = `Slave ${device.unitId} on ${device.serialPath}`;
  const result = (passed, detail) => ({
    ok: true, passed, test: test === 'port' ? 'COM port' : device.protocol==='modbus-ascii'?'ASCII ping':'RTU ping', detail, elapsedMs: Date.now() - start
  });
  let bus;
  try {
    ModbusClient ??= (await import('modbus-serial')).default;
    bus = await acquireSerial(device, ModbusClient, undefined, {diagnostic: true});
    if (test === 'port') return result(true, `${device.serialPath} is open with the saved serial settings.`);
    const point = mappings.find(m => m.deviceId === device.id && m.enabled !== false && m.access !== 'write');
    if (!point && device.protocol==='modbus-ascii') return result(false,'Register a readable Modbus ASCII tag to test the slave.');
    const probe = point ? `${point.tag} (${point.area} ${point.address})` : 'basic device identification (FC43/14)';
    return await bus.run(async client => {
      try {
        if (point) {
          const method = {holding:'readHoldingRegisters', input:'readInputRegisters', coil:'readCoils', discrete:'readDiscreteInputs'}[point.area];
          await client[method](point.address, registerCount(point));
        } else {
          await client.readDeviceIdentification(1, 0);
        }
        return result(true, `${unit} replied to ${probe}.`);
      } catch (error) {
        if (Number.isInteger(error.modbusCode) && error.modbusCode > 0 && error.modbusCode < 10) {
          return result(true, `${unit} replied with Modbus exception ${error.modbusCode} for ${probe}. No value was read.`);
        }
        const hint = point ? '' : '. Some devices do not implement identification. Register a documented readable tag to test its reply.';
        return result(false, `${unit} · ${probe} · ${error.message}${hint}`);
      } finally {
        await new Promise(resolve => setTimeout(resolve, serialFrameGapMs(device)));
      }
    });
  } catch (error) {
    return result(false, `${device.serialPath} · ${error.message}`);
  } finally {
    await bus?.close();
  }
}
export function createCommunicationApi({ manager = new CommunicationManager(), runtimeProject, loadInstalledDrivers, previewProfileRows, loadWriteRegistry, resolveModbusWritePolicy } = {}) {
  const installedDrivers=loadInstalledDrivers||listDriverPlugins;
  const writePolicy=resolveModbusWritePolicy ?? (runtimeProject ? ((d,m)=>modbusWriteAllowed(runtimeProject.communication,d,m)) : undefined);
  const middleware = (req, res, next) => {
    if (!req.url?.split('?')[0].startsWith('/api/communication/')) return next();
    void (async () => {
      const send = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
      try {
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host || req.headers['sec-fetch-site'] === 'cross-site') return send(403, { ok: false, error: 'Cross-origin device access is not allowed.' });
        const url = new URL(req.url, 'http://localhost'), route = url.pathname.slice('/api/communication/'.length);
        const visibleFrame = frame => {
          const result=allowedSnapshot(req,frame);
          const savedProject = req.authUser?.is_admin && req.eventScope && (!loadWriteRegistry || manager.get(frame.sessionId).projectId);
          return {...result,devices:result.devices.map(device=>{
            if (!['modbus-ascii','modbus-rtu','modbus-tcp','bacnet-mstp','dnp3-tcp','dnp3-serial','ethernet-ip','raw-tcp','opc-ua','opc-ua-native','mqtt','slmp-tcp','ethercat'].includes(device.protocol) || !device.writeToken) return device;
            if (savedProject && (['bacnet-mstp','dnp3-tcp','dnp3-serial','ethernet-ip','raw-tcp','opc-ua','opc-ua-native','mqtt','slmp-tcp','ethercat'].includes(device.protocol) ? loadWriteRegistry || runtimeProject : writePolicy)) return device;
            const {writeToken,...publicDevice}=device;
            return publicDevice;
          })};
        };
        const checkedSession = id => {
          const session=manager.get(id);
          if ((req.eventScope||session.scope)&&session.scope!==req.eventScope) deny('This communication session belongs to another project.');
          return session;
        };
        const snapshot = id => visibleFrame(manager.snapshot(id, checkedSession(id).scope, !!req.authUser?.is_admin));
        const configuration=async raw=>{
          if(Array.isArray(raw?.devices)&&raw.devices.some(d=>d?.protocol&&(!isBuiltinProtocol(d.protocol)||isOpcUaProtocol(d.protocol)))){
            if(!req.authUser||!req.eventScope)deny('Sign in to use an installed protocol driver.');
            if(loadInstalledDrivers)await loadInstalledDrivers();
          }
          return validateConfig(raw);
        };
        if(route==='drivers'&&req.method==='GET'){
          if(!req.authUser||!req.eventScope)return send(200,{ok:true,drivers:[]});
          const installed=await installedDrivers();
          return send(200,{ok:true,drivers:[nativeOpcUa,...installed].map(({manifest,details,selectable})=>({manifest,details,selectable}))});
        }
        if(route==='settings'){
          if(!req.eventScope)return send(401,{ok:false,error:'Please log in to the runtime.'});
          const requestedScope=req.headers['x-ngx-event-scope'],requestedProject=url.searchParams.get('project_id');
          if(requestedScope&&requestedScope!==req.eventScope||requestedProject&&![req.eventScope,runtimeProject?.deviceConfigProjectId].includes(requestedProject))deny('Project scope mismatch.');
          if(req.method==='GET'){
            const stored=events().communication(req.eventScope);
            return send(200,{ok:true,config:allowedCommunication(req,stored||runtimeProject?.communication||null),revision:registryRevision(stored)});
          }
          if(req.method!=='POST')return send(405,{ok:false,error:'Method not allowed.'});
          if(!req.authUser?.is_admin)return send(403,{ok:false,error:'Admin permission required to change communication settings.'});
          const input=await readJsonRequest(req);
          if(input.scope&&input.scope!==req.eventScope||input.project_id&&![req.eventScope,runtimeProject?.deviceConfigProjectId].includes(input.project_id))deny('Project scope mismatch.');
          const config=await configuration(input.config);
          const previous=events().communication(req.eventScope);
          const stored=events().saveCommunication(req.eventScope,config,{revision:input.revision,project:await manager.referenceProject?.()||runtimeProject});
          req.recordEvent?.('Device communication','Communication & Tags updated','Configuration','Success',{old:previous,new:config});
          return send(200,{ok:true,...stored});
        }
        if (req.method === 'GET' && route === 'ports') {
          const { default: ModbusRTU } = await import('modbus-serial');
          return send(200, { ok: true, ports: await ModbusRTU.getPorts() });
        }
        if (req.method === 'GET' && route === 'status') { const id = url.searchParams.get('id'), frame=snapshot(id); manager.touch(manager.get(id), url.searchParams.get('lease')); return send(200, frame); }
        if (req.method !== 'POST') return send(405, { ok: false, error: 'Method not allowed.' });
        if (!String(req.headers['content-type'] ?? '').includes('application/json')) return send(415, { ok: false, error: 'Send application/json.' });
        if(route==='import-preview'){
          if(req.eventScope&&!req.authUser?.is_admin)return send(403,{error:'Admin permission required.'});
          const input=await readJsonRequest(req);
          const config=runtimeProject?(events().communication(req.eventScope)||runtimeProject.communication):input.config;
          return send(200,previewMappingFile(await configuration(config),input.deviceId,input));
        }
        if(route==='profile-preview'){
          if(!previewProfileRows)return send(404,{ok:false,error:'Catalog profile loading is only available in the builder.'});
          if(req.eventScope&&!req.authUser?.is_admin)return send(403,{ok:false,error:'Admin permission required.'});
          const input=await readJsonRequest(req);
          const config=runtimeProject?(events().communication(req.eventScope)||runtimeProject.communication):input.config;
          return send(200,await previewProfileRows(await configuration(config),input.deviceId,input));
        }
        const carriesConfig = ['configure','validate','diagnose'].includes(route);
        const body = await readJsonRequest(req, carriesConfig ? undefined : 512 * 1024);
        if (route==='ethercat/discover') {
          if (!req.authUser?.is_admin || !req.eventScope) deny('Administrator access is required for EtherCAT discovery.');
          const drivers=await installedDrivers();
          if (!drivers.some(d=>d.manifest.protocolId==='ethercat' && d.manifest.version===body.version && d.selectable!==false)) throw new Error('Install and enable the EtherCAT driver first.');
          const {discoverEthercat}=await import('./ethercatDriver.mjs');
          return send(200,{ok:true,...await discoverEthercat(body)});
        }
        if (route === 'opc-ua/browse') {
          if (!req.authUser?.is_admin || !req.eventScope) deny('Admin access is required to browse OPC UA nodes.');
          if (!isOpcUaProtocol(body.device?.protocol)) throw new Error('Select an installed OPC UA device.');
          const {devices:[device]} = await configuration({version:1,devices:[body.device],mappings:[]});
          const controller = new AbortController();
          const cancel = () => controller.abort();
          res.once('close',cancel);
          let driver;
          try {
            driver = await openDriver(device, [], () => {}, controller.signal);
            return send(200, await driver.browse());
          } finally {
            res.off('close',cancel);
            await driver?.close();
          }
        }
        if (route === 'configure') {
          const config = await configuration(loadWriteRegistry && body.projectId ? body.config :
            (req.eventScope?events().communication(req.eventScope):null) ?? runtimeProject?.communication ?? body.config);
          const projectId=loadWriteRegistry ? body.projectId : undefined;
          if (projectId != null && (typeof projectId !== 'string' || !/^[\w-]{1,100}$/.test(projectId))) throw new Error('Invalid builder project ID.');
          const frame=manager.configure(config, body.lease,req.eventScope,projectId);return send(200,visibleFrame(frame));
        }
        if (route === 'validate') return send(200, { ok: true, config: await configuration(body.config) });
        if (route === 'diagnose') {
          const editorSession = body.sessionId && loadWriteRegistry && req.authUser?.is_admin ? checkedSession(body.sessionId) : null;
          const config = editorSession?.projectId ? editorSession.config :
            await configuration((req.eventScope?events().communication(req.eventScope):null) ?? runtimeProject?.communication ?? body.config);
          const device = config.devices.find(x => x.id === body.deviceId);
          if (!device) throw new Error('Save the device configuration first.');
          if(!canDevice(req,device.id))deny();
          if(body.test==='read'&&config.mappings.find(m=>m.id===body.mappingId)?.deviceId!==device.id)deny();
          const state = [...manager.sessions.values()].flatMap(x => [...x.devices.values()]).find(x => (x.desired || x.closing) && device.serialPath && x.device.serialPath && portKey(x.device.serialPath) === portKey(device.serialPath));
          if (isSerialModbus(device.protocol) && ['port','ping'].includes(body.test)) {
            if (state && !(body.sessionId && [...checkedSession(body.sessionId).devices.values()].includes(state)))
              throw new Error('This serial port is active in another communication session.');
            return send(200,await testSerial(device,config.mappings,body.test));
          }
          if (state) throw new Error('Disconnect this serial port before running a separate diagnostic.');
          const result = body.test === 'ping' ? await pingDevice(validateDevice(device)) : body.test === 'port' ? await testPort(device) : body.test === 'read' ? await readTest(config, body.mappingId) : null;
          if (!result) throw new Error('Unknown diagnostic test.');
          return send(200, result);
        }
        if (route === 'release') { if(manager.sessions.has(body.sessionId))snapshot(body.sessionId);manager.release(body.sessionId, body.lease); return send(200, { ok: true }); }
        snapshot(body.sessionId);
        const session = manager.get(body.sessionId);
        if (['modbus-write','bacnet-write','dnp3-tcp-write','dnp3-serial-write','ethernet-ip-write','raw-tcp-write','opc-ua-write','ethercat-write','slmp-write','mqtt-publish'].includes(route) && !session.leases.has(body.lease)) deny('This write requires the current communication lease.');
        manager.touch(session, body.lease);
        if(['connect','disconnect'].includes(route)&&body.deviceId&&!canDevice(req,body.deviceId))deny();
        if(route==='s7-write'&&!canDevice(req,session.config.mappings.find(m=>m.id===body.mappingId)?.deviceId))deny();
        if(req.eventScope)for(const state of session.devices.values()) {
          state.eventScopes??=new Set();state.eventScopes.add(req.eventScope);
          state.auditTransition=()=>{if(state.lastEventState===state.state)return;state.lastEventState=state.state;
            for(const scope of state.eventScopes)try{events().append(scope,'Device communication','Device '+state.state,'System',state.device.name||state.device.id,state.state,{protocol:state.device.protocol});}catch(e){console.error('Device event persistence:',e.message);}};
        }
        if (route === 'connect') {
          const device = session.devices.get(body.deviceId)?.device;
          if(device?.serialPath){
            for(const other of manager.sessions.values())for(const state of other.devices.values()){
              const live=state.device;
              if(!(state.desired||state.closing)||!live.serialPath||portKey(live.serialPath)!==portKey(device.serialPath))continue;
              if(other===session&&live.id===device.id)continue;
              const sharedBus=other===session&&isSerialModbus(device.protocol)&&live.protocol===device.protocol&&
                live.unitId!==device.unitId&&['baudRate','dataBits','stopBits','parity'].every(k=>live[k]===device[k]);
              if(!sharedBus)throw new Error('This serial port is already in use by another configured device.');
            }
          }
          manager.connect(body.sessionId, body.deviceId,{browseUnmapped:!!req.authUser?.is_admin && !!req.eventScope});return send(200,snapshot(body.sessionId));
        }
        if (route === 'disconnect') {
          if (restricted(req) && !body.deviceId) {
            const allowed = session.config.devices.filter(device => canDevice(req,device.id));
            await Promise.all(allowed.map(device => manager.disconnect(body.sessionId,device.id)));
          } else await manager.disconnect(body.sessionId,body.deviceId);
          return send(200,snapshot(body.sessionId));
        }
        if(route==='mqtt-publish'){
          if(!req.authUser?.is_admin||!req.eventScope||!canDevice(req,body.deviceId))deny('Project Admin access is required to publish.');
          if(loadWriteRegistry?!session.projectId:!runtimeProject)deny('Open a saved project before publishing.');
          validateMqttPublish(body.topic,body.message);
          await manager.publishMqtt(body.sessionId,body.deviceId,body.topic,body.message,body.writeToken,async device=>{
            const registry=loadWriteRegistry?await loadWriteRegistry(req,session.projectId):events().communication(req.eventScope)??runtimeProject.communication;
            const saved=registry?.devices.find(d=>d.id===device.id);
            if(!session.leases.has(body.lease)||!saved||registryRevision(validateDevice(saved))!==registryRevision(device))
              deny('The saved MQTT connection changed. Reopen the project before publishing.');
          });
          req.recordEvent?.('Operator control','MQTT message sent',body.deviceId,'Sent',{topic:body.topic,bytes:Buffer.byteLength(body.message),qos:0});
          return send(200,{ok:true,snapshot:snapshot(body.sessionId)});
        }
        if (['modbus-write','bacnet-write','dnp3-tcp-write','dnp3-serial-write','ethernet-ip-write','raw-tcp-write','opc-ua-write','ethercat-write','slmp-write'].includes(route)) {
          const bacnet=route==='bacnet-write',raw=route==='raw-tcp-write',opcUa=route==='opc-ua-write',slmp=route==='slmp-write',ethercat=route==='ethercat-write';
          const dnp3Tcp=route==='dnp3-tcp-write',dnp3Serial=route==='dnp3-serial-write',eip=route==='ethernet-ip-write';
          const autoHost=dnp3Tcp||dnp3Serial||eip;
          const autoProto=dnp3Tcp?'dnp3-tcp':dnp3Serial?'dnp3-serial':'ethernet-ip';
          const label=ethercat?'EtherCAT':slmp?'SLMP':opcUa?'OPC UA':raw?'Raw TCP':bacnet?'BACnet':dnp3Tcp?'DNP3 TCP':dnp3Serial?'DNP3 Serial':eip?'EtherNet/IP':'Modbus';
          if (!req.authUser?.is_admin || !req.eventScope || !req.recordEvent) deny('Sign in as Admin to write a '+label+' tag.');
          if (!(bacnet||raw||opcUa||slmp||ethercat||autoHost ? loadWriteRegistry || runtimeProject : writePolicy) || loadWriteRegistry && !session.projectId) deny('Select a saved project with an approved '+label+' write mapping.');
          if (body.confirmed !== true) throw new Error('Confirm this individual '+label+' write first.');
          const discovered = opcUa || ((bacnet || autoHost) && (body.nodeId!==undefined || body.deviceId!==undefined))
            ? {nodeId:body.nodeId,deviceId:body.deviceId} : undefined;
          if (discovered && (body.mappingId!==undefined || typeof discovered.nodeId!=='string' || !discovered.nodeId || typeof discovered.deviceId!=='string' || !discovered.deviceId))
            throw new Error('Select one saved mapping or one discovered device object.');
          const target = discovered ? discovered.deviceId+'/'+discovered.nodeId : body.mappingId;
          const authorize = async (device,mapping) => {
            if (!canDevice(req,device.id)) deny();
            if (!session.leases.has(body.lease)) deny('This write requires the current communication lease.');
            const saved=loadWriteRegistry ? await loadWriteRegistry(req,session.projectId) : events().communication(req.eventScope) ?? runtimeProject?.communication;
            const current = saved && validateConfig(saved);
            const storedDevice=current?.devices.find(item=>item.id===device.id);
            const storedMapping=current?.mappings.find(item=>item.id===mapping.id && item.deviceId===device.id);
            if (!storedDevice || registryRevision(storedDevice)!==registryRevision(device) ||
                !discovered && (!storedMapping || registryRevision(storedMapping)!==registryRevision(mapping)))
              deny('This saved project does not authorize this '+label+' write. Reopen the current configuration.');
            if (opcUa) {
              const sameEndpoint = new Set(current.devices.filter(item => isOpcUaProtocol(item.protocol) &&
                item.host.toLowerCase()===device.host.toLowerCase() && item.port===device.port &&
                (item.driverConfig.endpointPath??'')===(device.driverConfig.endpointPath??'')).map(item=>item.id));
              const target=mapping.driverFields;
              const mapped=current.mappings.some(m=>{
                if(!sameEndpoint.has(m.deviceId)||!matchesOpcUaNode(m.driverFields,target))return false;
                return !allowsOpcUaNodeWrite(m,target);
              });
              if (!isOpcUaProtocol(storedDevice.protocol) || !mapping.writeEnabled || mapped)
                deny('This saved endpoint does not authorize writes to discovered OPC UA nodes.');
              return;
            }
            if (bacnet) {
              const point = bacnetPointKey(mapping.driverFields);
              const deviceIds = new Set(current.devices.filter(item => item.protocol==='bacnet-mstp' &&
                portKey(item.serialPath)===portKey(device.serialPath) && item.driverConfig.targetMac===device.driverConfig.targetMac &&
                item.driverConfig.deviceInstance===device.driverConfig.deviceInstance).map(item => item.id));
              const aliases = current.mappings.filter(item => deviceIds.has(item.deviceId) && bacnetPointKey(item.driverFields)===point && item!==storedMapping);
              if (aliases.some(alias => discovered || alias.enabled===false || !alias.writeEnabled ||
                  (alias.bacnetWriteMode ?? 'priority')!==(mapping.bacnetWriteMode ?? 'priority') ||
                  registryRevision(alias.driverFields)!==registryRevision(mapping.driverFields) ||
                  ['type','access','scale','offset','writeMin','writeMax'].some(key => alias[key]!==mapping[key])))
                deny('This BACnet object has a saved mapping with different permissions. Reopen the current configuration.');
            }
            if(raw){
              const groupId=mapping.streamWrite?.groupId;
              const targetIds=body.value!==null&&typeof body.value==='object'&&!Array.isArray(body.value)?Object.keys(body.value):[mapping.id];
              const lookup=(c,id)=>c.mappings.find(m=>m.id===id && m.deviceId===device.id && m.streamWrite?.groupId===groupId);
              if(storedDevice.protocol!=='raw-tcp'||!groupId||!targetIds.length||targetIds.some(id=>{
                const savedField=lookup(current,id),sessionField=lookup(session.config,id);
                return !savedField||!sessionField||!savedField.writeEnabled||savedField.enabled===false||
                  registryRevision(savedField)!==registryRevision(sessionField);
              }))deny('Reopen the current saved Raw TCP command mapping.');
              return;
            }
            if (autoHost) {
              const keyFn = eip ? eipPointKey : dnp3PointKey;
              const point = keyFn(mapping.driverFields);
              const deviceIds = new Set(current.devices.filter(item => item.protocol === autoProto && (
                dnp3Serial
                  ? portKey(item.serialPath) === portKey(device.serialPath) && item.driverConfig.outstationAddress === device.driverConfig.outstationAddress
                  : item.host.toLowerCase() === device.host.toLowerCase() && item.port === device.port
              )).map(item => item.id));
              const aliases = current.mappings.filter(item => deviceIds.has(item.deviceId) && keyFn(item.driverFields) === point && item !== storedMapping);
              if (aliases.some(alias => discovered || alias.enabled === false || !alias.writeEnabled ||
                  registryRevision(alias.driverFields) !== registryRevision(mapping.driverFields) ||
                  ['type', 'access', 'scale', 'offset', 'writeMin', 'writeMax'].some(key => alias[key] !== mapping[key])))
                deny('This '+label+' object has a saved mapping with different permissions. Reopen the current configuration.');
            }
            const allowed=ethercat ? storedDevice.protocol==='ethercat' && storedMapping.writeEnabled && storedMapping.enabled!==false : slmp ? slmpWriteAllowed(current,storedDevice,storedMapping) : bacnet ? storedDevice.protocol==='bacnet-mstp' && (discovered || storedMapping.enabled!==false && storedMapping.writeEnabled) : autoHost ? storedDevice.protocol===autoProto && (discovered || storedMapping.enabled!==false && storedMapping.writeEnabled) :
              modbusWriteAllowed(current,storedDevice,storedMapping) && await writePolicy(storedDevice,storedMapping,req.eventScope,session.projectId)===true;
            if (!allowed) deny('This saved project does not authorize this '+label+' write.');
          };
          const requestDetails={value:body.value,projectId:session.projectId,...(bacnet&&body.priority!==undefined?{priority:body.priority}:{})};
          req.recordEvent('Operator control',label+' write requested',target,'Requested',requestDetails);
          try {
            const result=await manager.writeConfirmed(ethercat?'ethercat':slmp?'slmp-tcp':opcUa?'opc-ua':raw?'raw-tcp':bacnet?'bacnet-mstp':autoHost?autoProto:'modbus',body.sessionId,body.mappingId,body.value,body.writeToken,authorize,discovered,body.priority);
            let outcome=raw?'Sent':result.verified ? 'Verified' : result.actual!==undefined || result.readbackError || result.slotError || result.priorityVerified===false ? 'Unconfirmed' : 'Acknowledged';
            if (bacnet && result.priorityVerified && !result.verified) {
              if (body.value === null) outcome='Released';
              else if (result.higherPriority !== undefined && result.higherValue === result.actual) outcome='Overridden';
              else outcome='Stored';
            }
            const {priority,priorityVerified,slotValue,slotError,higherPriority,higherValue,priorityScanError}=result;
            req.recordEvent('Operator control',label+' write completed',target,outcome,{value:body.value,actual:result.actual,readbackError:result.readbackError,
              ...(bacnet && body.priority !== undefined ? {requestedPriority:body.priority} : {}),
              priority,priorityVerified,slotValue,slotError,higherPriority,higherValue,priorityScanError,projectId:session.projectId});
            return send(200,{...result,...(bacnet?{outcome}:{}),snapshot:snapshot(body.sessionId)});
          } catch(error) {
            req.recordEvent('Operator control',label+' write failed',target,error.writeUnconfirmed ? 'Unconfirmed' : 'Failed',{message:String(error.message),projectId:session.projectId});
            throw error;
          }
        }
        if (route === 's7-write') {
          req.recordEvent?.('Operator control','S7 write requested',body.mappingId,'Requested',{value:body.value});
          try {const result=await manager.writeS7(body.sessionId,body.mappingId,body.value,body.writeToken);req.recordEvent?.('Operator control','S7 write completed',body.mappingId,result.verified?'Verified':'Unconfirmed',{value:body.value,verified:result.verified,actual:result.actual});return send(200,{...result,snapshot:allowedSnapshot(req,result.snapshot)});}
          catch(e){req.recordEvent?.('Operator control','S7 write failed',body.mappingId,'Failed',{message:String(e.message)});throw e;}
        }
        return send(404, { ok: false, error: 'Communication route not found.' });
      } catch (error) { if (!res.destroyed) send(error.status >=400&&error.status<=599 ? error.status : 400, { ok: false, error: String(error.message ?? error).slice(0, 500) }); }
    })();
  };
  middleware.manager = manager; middleware.close = () => manager.close();
  return middleware;
}
