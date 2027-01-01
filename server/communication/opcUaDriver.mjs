import {isIP} from 'node:net';
import {OpcUaSession} from './opcUaSession.mjs';
import {discoverOpcUaNodes} from './opcUaDiscovery.mjs';
import {convertValue} from './config.mjs';

const types = {Boolean:'boolean', Int16:'int16', UInt16:'uint16', Int32:'int32', UInt32:'uint32', Float:'float32', Double:'number'};
const opcUaDataTypes = {boolean:'Boolean', int16:'Int16', uint16:'UInt16', int32:'Int32', uint32:'UInt32', float32:'Float', number:'Double'};

function connectionSettings(device) {
  const {endpointPath = '', securityProfile} = device.driverConfig;
  if (endpointPath && (!endpointPath.startsWith('/') || /[\s?#\\\x00-\x1f]/.test(endpointPath))) {
    throw new Error('Enter the OPC UA endpoint path beginning with /, or leave it empty.');
  }
  const host = isIP(device.host) === 6 ? '[' + device.host + ']' : device.host;
  const endpointUrl = 'opc.tcp://' + host + ':' + device.port + endpointPath;
  if (!securityProfile) return {endpointUrl, authentication:'anonymous', securityMode:'None', securityPolicy:'None'};
  let profiles;
  try { profiles = JSON.parse(process.env.NGX_OPCUA_PROFILES || '{}'); }
  catch { throw new Error('Invalid NGX_OPCUA_PROFILES server configuration.'); }
  const profile = profiles && Object.hasOwn(profiles, securityProfile) && profiles[securityProfile];
  if (!profile || profile.endpointUrl !== endpointUrl) throw new Error('The OPC UA security profile must be configured for this exact endpoint on the Builder host.');
  const {securityMode, securityPolicy, authentication} = profile;
  if (!['None','Sign','SignAndEncrypt'].includes(securityMode) ||
      !['None','Basic256Sha256','Aes128_Sha256_RsaOaep','Aes256_Sha256_RsaPss'].includes(securityPolicy) ||
      (securityMode === 'None') !== (securityPolicy === 'None') ||
      !['anonymous','username'].includes(authentication)) throw new Error('Invalid security mode, policy or authentication in the OPC UA profile.');
  if (authentication === 'username' && (!profile.username || !profile.passwordEnv)) throw new Error('Set username and passwordEnv in the OPC UA profile.');
  return profile;
}

const integerRanges={Int16:[-32768,32767],UInt16:[0,65535],Int32:[-2147483648,2147483647],UInt32:[0,4294967295]};
function wireValue(type,value) {
  if(type==='Boolean'&&typeof value==='boolean')return value;
  const range=integerRanges[type];
  if(range&&Number.isInteger(value)&&value>=range[0]&&value<=range[1])return value;
  if(type==='Double'&&Number.isFinite(value))return value;
  if(type==='Float'&&Number.isFinite(value)&&Number.isFinite(Math.fround(value)))return Math.fround(value);
  throw new Error('Enter a valid OPC UA '+type+' value.');
}

export async function openOpcUaDriver(device, mappings, receive, signal, allowWrite=false) {
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  active.throwIfAborted();
  const transport = new OpcUaSession(device, connectionSettings(device));
  const driverOwnerKey = (device.id || 'opcua') + ':' + Math.random().toString(36).slice(2, 10);
  const MONITOR_LIMIT_RE = /Bad(?:TooManyMonitoredItems|MaxMonitoredItems|TooManySubscriptions|MonitoredItemFilterUnsupported|ServiceUnsupported|NotImplemented|SubscriptionIdInvalid|InternalError)/i;
  let monitoredGroups = [];
  let subscribedNodeIds = new Set();
  let overflowActive = false;
  let subscriptionActive = false;
  let subscriptionFallback = false;
  let subscribedKey = '';
  let offSubTerminated = () => {};
  let detachPromise = null;

  function detachMonitoredGroups() {
    const groups = monitoredGroups;
    const hadMonitored = subscribedNodeIds.size > 0;
    monitoredGroups = [];
    subscribedNodeIds = new Set();
    overflowActive = false;
    subscriptionActive = false;
    subscribedKey = '';
    transport.unregisterOverflow(driverOwnerKey);
    if (hadMonitored) transport.setMonitoredItemsCapped(false);
    if (!groups.length) return Promise.resolve();
    const tasks = groups.map(group => {
      try {
        group.removeAllListeners?.();
        if (group._terminated || !group.subscription?.isActive) return Promise.resolve();
        return Promise.resolve(group.terminate?.()).catch(() => {});
      } catch {
        return Promise.resolve();
      }
    });
    const p = Promise.race([
      Promise.allSettled(tasks),
      new Promise(r => setTimeout(r, 1500)),
    ]);
    detachPromise = p;
    return p;
  }

  const drop = () => {
    offSubTerminated();
    offSubTerminated = () => {};
    void detachMonitoredGroups();
    transport.drop();
  };
  active.addEventListener('abort', drop, {once:true});
  async function close() {
    offSubTerminated();
    offSubTerminated = () => {};
    const detached = detachMonitoredGroups();
    await detached;
    controller.abort();
    transport.drop();
    await Promise.all([...transport.cleanup]);
  }
  try {
    let session = await transport.open(active);
    const sdk = await import('node-opcua');
    let maxBatchSize = 100;
    let nextPollOffset = 0;

    function bindSubTerminated() {
      offSubTerminated();
      offSubTerminated = transport.onSubscriptionTerminated(() => {
        void detachMonitoredGroups();
      });
    }
    bindSubTerminated();

    async function ensureActiveSession() {
      if (transport.isConnected() && transport.session === session) {
        return session;
      }
      active.throwIfAborted();
      void detachMonitoredGroups();
      session = await transport.open(active);
      bindSubTerminated();
      return session;
    }

    function isGoodStatus(st) {
      return Boolean(st && (st.isGood() || st.isGoodish?.()));
    }

    async function readBatch(readItems) {
      const curSession = await ensureActiveSession();
      try {
        const reply = await transport.bounded(() => curSession.read(readItems), active);
        if (!Array.isArray(reply) || reply.length !== readItems.length) {
          throw new Error('OPC UA read result count differs from request.');
        }
        return reply;
      } catch (error) {
        if (readItems.length > 1 && /BadTooManyOperations/i.test(String(error))) {
          const middle = Math.ceil(readItems.length / 2);
          maxBatchSize = Math.max(1, Math.min(maxBatchSize, middle));
          return [
            ...(await readBatch(readItems.slice(0, middle))),
            ...(await readBatch(readItems.slice(middle))),
          ];
        }
        throw error;
      }
    }

    function applyReadDataValue(mapping, arrayPreview, data) {
      if (arrayPreview && data.statusCode.equals(sdk.StatusCodes.BadIndexRangeNoData)) {
        receive(mapping, null, 'PLC returned no data for this array range (BadIndexRangeNoData).');
        return;
      }
      if (/Overload/i.test(String(data.statusCode?.name || data.statusCode || ''))) {
        transport.notifyOverload();
      }
      if (!isGoodStatus(data.statusCode)) {
        receive(mapping, undefined, 'OPC UA read: ' + data.statusCode.toString());
        return;
      }
      if (data.value.dataType === sdk.DataType.Null || data.value.value == null) {
        receive(mapping, null, 'PLC returned Null for this node.');
        return;
      }
      if (arrayPreview && data.value.arrayType === sdk.VariantArrayType.Array && types[sdk.DataType[data.value.dataType]] === mapping.type) {
        const values = data.value.value;
        const shown = Array.from(values.slice(0, 64));
        receive(mapping, '[' + shown.join(', ') + (values.length > 64 ? ', …' : '') + ']');
        return;
      }
      if (data.value.arrayType !== sdk.VariantArrayType.Scalar || types[sdk.DataType[data.value.dataType]] !== mapping.type) {
        receive(mapping, undefined, 'OPC UA node type differs from its mapped scalar type.');
        return;
      }
      receive(mapping, convertValue(data.value.value, mapping));
    }

    async function monitorChunk(subscription, chunkEntries, samplingInterval) {
      const itemsToMonitor = chunkEntries.map(e => e.readItem);
      const createGroup = () => new Promise((resolve, reject) => {
        const group = sdk.ClientMonitoredItemGroup.create(
          subscription,
          itemsToMonitor,
          { samplingInterval, discardOldest: true, queueSize: 1 },
          sdk.TimestampsToReturn.Both
        );
        let settled = false;
        const onInit = () => {
          if (settled) return;
          settled = true;
          group.off('terminated', onTerm);
          resolve(group);
        };
        const onTerm = (err) => {
          if (settled) return;
          settled = true;
          group.off('initialized', onInit);
          reject(err instanceof Error ? err : new Error(String(err || 'MonitoredItemGroup terminated')));
        };
        group.on('err', () => {});
        group.on('changed', (_item, dataValue, index) => {
          if (active.aborted) return;
          const entry = chunkEntries[index];
          if (!entry) return;
          try {
            applyReadDataValue(entry.mapping, entry.arrayPreview, dataValue);
          } catch (error) {
            if (!active.aborted) receive(entry.mapping, undefined, error.message);
          }
        });
        group.once('initialized', onInit);
        group.once('terminated', onTerm);
      });

      try {
        const group = await transport.bounded(createGroup, active, 'OPC UA monitor items');
        if (active.aborted) {
          void group.terminate?.().catch(() => {});
          return { groups: [], subscribed: [], overflow: [] };
        }
        const subscribed = [];
        const overflow = [];
        if (Array.isArray(group.monitoredItems)) {
          for (let i = 0; i < group.monitoredItems.length && i < chunkEntries.length; i++) {
            const st = group.monitoredItems[i]?.statusCode;
            const entry = chunkEntries[i];
            if (!st || isGoodStatus(st)) {
              subscribed.push(entry);
            } else if (MONITOR_LIMIT_RE.test(st.toString())) {
              overflow.push(entry);
            } else {
              receive(entry.mapping, undefined, 'OPC UA monitor: ' + st.toString());
            }
          }
        }
        // If zero items were accepted by the server in this chunk (e.g. S7-1200 200-item cap reached),
        // cleanly discard the empty group immediately instead of holding an empty handle.
        if (subscribed.length === 0) {
          try { group.removeAllListeners?.(); void group.terminate?.().catch(() => {}); } catch {}
          return { groups: [], subscribed, overflow };
        }
        return { groups: [group], subscribed, overflow };
      } catch (error) {
        if (chunkEntries.length > 1 && /BadTooManyOperations/i.test(String(error))) {
          const middle = Math.ceil(chunkEntries.length / 2);
          maxBatchSize = Math.max(1, Math.min(maxBatchSize, middle));
          const left = await monitorChunk(subscription, chunkEntries.slice(0, middle), samplingInterval);
          const right = await monitorChunk(subscription, chunkEntries.slice(middle), samplingInterval);
          return {
            groups: [...left.groups, ...right.groups],
            subscribed: [...left.subscribed, ...right.subscribed],
            overflow: [...left.overflow, ...right.overflow],
          };
        }
        throw error;
      }
    }

    function registerOverflowEntries(overflowEntries, intervalMs) {
      if (!overflowEntries.length) {
        overflowActive = false;
        transport.unregisterOverflow(driverOwnerKey);
        return;
      }
      overflowActive = true;
      transport.registerOverflow(
        driverOwnerKey,
        intervalMs,
        overflowEntries.map(entry => ({
          readItem: entry.readItem,
          applyDataValue: (dv) => {
            if (active.aborted) return;
            try { applyReadDataValue(entry.mapping, entry.arrayPreview, dv); }
            catch (err) { if (!active.aborted) receive(entry.mapping, undefined, err.message); }
          },
          applyError: (msg) => {
            if (!active.aborted) receive(entry.mapping, undefined, msg);
          },
        }))
      );
    }

    async function ensureSubscriptions(enabledMappings, mappingsKey) {
      // Respect user-configured device pollMs so small PLCs (e.g. S7-1200) are not CPU-saturated.
      const configuredPollMs = Math.max(250, Math.min(10000, Number(device.pollMs) || 1000));
      const publishingInterval = Math.max(250, Math.min(1000, configuredPollMs));
      const samplingInterval = configuredPollMs;

      await detachMonitoredGroups();
      const activeSession = await ensureActiveSession();

      const entries = [];
      for (const mapping of enabledMappings) {
        try {
          const nodeId = await transport.nodeId(mapping.driverFields, activeSession, active);
          const arrayPreview = Boolean(mapping.previewRow && mapping.driverFields.isArray);
          entries.push({
            mapping,
            arrayPreview,
            nodeId,
            readItem: {
              nodeId,
              attributeId: sdk.AttributeIds.Value,
              ...(arrayPreview ? {indexRange:'0:64'} : {}),
            },
          });
        } catch (error) {
          if (!active.aborted) receive(mapping, undefined, error.message);
          if (active.aborted || transport.session !== activeSession || /Bad(?:Session|SecureChannel|Connection|ServerNotConnected|CommunicationError)/i.test(error.message)) throw error;
        }
      }

      if (!entries.length) {
        subscriptionActive = true;
        subscribedKey = mappingsKey;
        return true;
      }

      // If this shared endpoint already hit the PLC's MonitoredItem cap (e.g. S7-1200 max 200 items),
      // route directly into the shared coalesced overflow reader without firing doomed CreateMonitoredItems RPCs.
      if (transport.isMonitoredItemsCapped()) {
        registerOverflowEntries(entries, Math.max(2000, configuredPollMs));
        subscriptionActive = true;
        subscribedKey = mappingsKey;
        return true;
      }

      const subscription = await transport.ensureSubscription(activeSession, active, publishingInterval);
      if (!subscription) {
        registerOverflowEntries(entries, Math.max(2000, configuredPollMs));
        subscriptionActive = true;
        subscribedKey = mappingsKey;
        return true;
      }

      const created = [];
      const overflowEntries = [];
      const nextSubscribedIds = new Set();
      try {
        for (let offset = 0; offset < entries.length; offset += Math.max(1, maxBatchSize)) {
          active.throwIfAborted();
          const chunk = entries.slice(offset, offset + Math.max(1, maxBatchSize));
          if (transport.isMonitoredItemsCapped()) {
            overflowEntries.push(...chunk);
            continue;
          }
          const res = await monitorChunk(subscription, chunk, samplingInterval);
          created.push(...res.groups);
          for (const s of res.subscribed) nextSubscribedIds.add(s.nodeId);
          if (res.overflow.length > 0) {
            transport.setMonitoredItemsCapped(true);
            overflowEntries.push(...res.overflow);
          }
        }
        monitoredGroups = created;
        subscribedNodeIds = nextSubscribedIds;
        registerOverflowEntries(overflowEntries, Math.max(1500, configuredPollMs));
        subscriptionActive = true;
        subscribedKey = mappingsKey;
        return true;
      } catch (error) {
        for (const g of created) {
          try { g.removeAllListeners?.(); void g.terminate?.().catch(() => {}); } catch {}
        }
        if (MONITOR_LIMIT_RE.test(String(error))) {
          transport.setMonitoredItemsCapped(true);
          registerOverflowEntries(entries, Math.max(1500, configuredPollMs));
          subscriptionActive = true;
          subscribedKey = mappingsKey;
          return true;
        }
        throw error;
      }
    }

    return {
      close,
      get pushActive() { return subscriptionActive || overflowActive; },
      async browse({includeArrays=false}={}) {
        const activeSession = await ensureActiveSession();
        const result = await discoverOpcUaNodes(activeSession, (work, scoped) => transport.bounded(work, scoped), active, {includeArrays});
        for (const node of result.nodes) {
          if (node.nodeId) transport.setCachedWriteAccess(node.nodeId, Boolean(node.serverWriteAllowed));
        }
        return {nodes:result.nodes.map(({nodeId, namespaceUri, displayName, dataType, isArray,serverWriteAllowed}) =>
          ({nodeId, namespaceUri, displayName, type:types[dataType],dataType,access:serverWriteAllowed?'read-write':'read',
            writeEnabled:allowWrite&&serverWriteAllowed,...(isArray?{isArray:true}:{})})), truncated:result.truncated, warnings:result.warnings};
      },
      async write(mapping,input,authorize) {
        const point=mapping.driverFields;
        const isDiscoveredWritable=Boolean(point.writeEnabled&&mapping.previewRow);
        const isRegisteredWritable=Boolean(!mapping.previewRow&&mapping.access==='read-write'&&mapping.enabled!==false);
        if(!allowWrite||(!isDiscoveredWritable&&!isRegisteredWritable))throw new Error('Select a writable OPC UA tag or discovered node with a confirmed-write driver.');
        const dataType=point.dataType||opcUaDataTypes[mapping.type];
        if(!dataType||!sdk.DataType[dataType])throw new Error('Unsupported OPC UA data type for write.');
        const activeSession = await ensureActiveSession();
        transport.noteWriteActivity();
        const nodeId=await transport.nodeId(point,activeSession,active);
        const read=attributeId=>transport.bounded(()=>activeSession.read({nodeId,attributeId}),active,'OPC UA write readback',{write:true});
        let cachedWritable = transport.getCachedWriteAccess(nodeId);
        if (cachedWritable === undefined) {
          const access=await read(sdk.AttributeIds.UserAccessLevel);
          cachedWritable = Boolean(isGoodStatus(access.statusCode) && (access.value.value & 2));
          if (isGoodStatus(access.statusCode)) transport.setCachedWriteAccess(nodeId, cachedWritable);
        }
        if (!cachedWritable) throw new Error('This OPC UA session does not have CurrentWrite access.');
        let value;
        if(point.isArray){
          const dimensions=await read(sdk.AttributeIds.ArrayDimensions);
          const length=dimensions.value.value?.[0];
          if(!isGoodStatus(dimensions.statusCode)||!Array.isArray(input)||!input.length||input.length>4096||length>0&&input.length!==length)
            throw new Error('Enter a complete OPC UA array'+(length?' of '+length+' elements':'')+' (maximum 4096).');
          value=input.map(v=>wireValue(dataType,v));
        }else{
          const rawInput=(!mapping.previewRow&&dataType!=='Boolean'&&typeof input==='number'&&(mapping.scale!==1||mapping.offset!==0))
            ? (input-(mapping.offset??0))/(mapping.scale??1)
            : input;
          value=wireValue(dataType,rawInput);
        }
        const variant=new sdk.Variant({dataType:sdk.DataType[dataType],
          arrayType:point.isArray?sdk.VariantArrayType.Array:sdk.VariantArrayType.Scalar,value});
        await authorize();
        // Re-verify session right before dispatching write; if a WAN blip dropped it during authorize(), reopen cleanly before sending!
        const writeSession = await ensureActiveSession();
        transport.noteWriteActivity();
        let status;
        try{status=await transport.bounded(()=>writeSession.write({nodeId,attributeId:sdk.AttributeIds.Value,value:{value:variant}}),active,'OPC UA write',{write:true});}
        catch(cause){throw Object.assign(new Error('OPC UA write acknowledgement unavailable. Check the node before retrying. '+cause.message),{writeUnconfirmed:true});}
        transport.noteWriteActivity();
        if(!isGoodStatus(status)){
          if(/Bad(?:UserAccessDenied|NotWritable)/i.test(status.toString())) transport.setCachedWriteAccess(nodeId, false);
          throw new Error('OPC UA write rejected: '+status.toString());
        }
        // Strict device readback verification (maxAge = 0 forces fresh PLC source read).
        // Never optimistically display the written value or report WRITE VERIFIED until the PLC confirms it on readback.
        const readFreshValue = () => transport.bounded(
          () => writeSession.read({ nodeId, attributeId: sdk.AttributeIds.Value }, 0),
          active,
          'OPC UA write readback',
          { write: true }
        );
        try{
          let reply;
          let actual;
          let verified = false;
          const maxReadbackAttempts = 3;
          for (let attempt = 1; attempt <= maxReadbackAttempts; attempt++) {
            reply = await readFreshValue();
            if(!isGoodStatus(reply.statusCode)||reply.value.dataType!==variant.dataType||reply.value.arrayType!==variant.arrayType||reply.value.value==null)
              throw new Error('No matching typed value returned: '+reply.statusCode.toString());
            actual=point.isArray?Array.from(reply.value.value):reply.value.value;
            verified=point.isArray?actual.length===value.length&&actual.every((v,i)=>v===value[i]):actual===value;
            if (verified || attempt === maxReadbackAttempts) break;
            await new Promise(r => setTimeout(r, 200));
            active.throwIfAborted();
          }
          transport.noteWriteActivity();
          if(point.isArray){
            const shown=actual.slice(0,64);
            receive(mapping,'['+shown.join(', ')+(actual.length>64?', …':'')+']');
          }else{
            receive(mapping,convertValue(actual,mapping));
          }
          return {acknowledged:true,verified,actual:point.isArray||mapping.previewRow?actual:convertValue(actual,mapping)};
        }catch(error){return {acknowledged:true,verified:false,readbackError:error.message};}
      },
      async poll({shouldYield}={}) {
        await ensureActiveSession();
        const enabledMappings = mappings.filter(mapping => mapping.enabled !== false);
        if (!enabledMappings.length) return;

        if (!subscriptionFallback) {
          const mappingsKey = enabledMappings.map(m => (m.id || '') + ':' + (m.driverFields?.namespaceUri || '') + ':' + (m.driverFields?.nodeId || '')).join('\0');
          if (subscriptionActive && mappingsKey === subscribedKey) {
            // Subscription is alive and pushing DataChange updates in real time — zero polling RPCs needed!
            return;
          }
          const subscribed = await ensureSubscriptions(enabledMappings, mappingsKey);
          if (subscribed) return;
        }

        // Fallback batched polling only for servers that explicitly reject OPC UA Subscriptions
        if (nextPollOffset >= enabledMappings.length) nextPollOffset = 0;
        let processed = 0;
        while (processed < enabledMappings.length) {
          if (shouldYield?.()) break;
          active.throwIfAborted();
          const chunkSize = Math.min(Math.max(1, maxBatchSize), enabledMappings.length - nextPollOffset, enabledMappings.length - processed);
          const chunk = enabledMappings.slice(nextPollOffset, nextPollOffset + chunkSize);
          nextPollOffset = (nextPollOffset + chunk.length) % enabledMappings.length;
          processed += chunk.length;

          const entries = [];
          for (const mapping of chunk) {
            try {
              const nodeId = await transport.nodeId(mapping.driverFields, session, active);
              // Unmapped monitoring can display a published array without creating project tags.
              const arrayPreview = Boolean(mapping.previewRow && mapping.driverFields.isArray);
              entries.push({
                mapping,
                arrayPreview,
                readItem: {
                  nodeId,
                  attributeId: sdk.AttributeIds.Value,
                  ...(arrayPreview ? {indexRange:'0:64'} : {}),
                },
              });
            } catch (error) {
              if (!active.aborted) receive(mapping, undefined, error.message);
              if (active.aborted || transport.session !== session || /Bad(?:Session|SecureChannel|Connection|ServerNotConnected|CommunicationError)/i.test(error.message)) throw error;
            }
          }
          if (!entries.length) continue;

          try {
            const results = await readBatch(entries.map(entry => entry.readItem));
            for (let i = 0; i < entries.length; i++) {
              try {
                applyReadDataValue(entries[i].mapping, entries[i].arrayPreview, results[i]);
              } catch (error) {
                if (!active.aborted) receive(entries[i].mapping, undefined, error.message);
              }
            }
          } catch (error) {
            for (const entry of entries) {
              if (!active.aborted) receive(entry.mapping, undefined, error.message);
            }
            if (active.aborted || transport.session !== session || /Bad(?:Session|SecureChannel|Connection|ServerNotConnected|CommunicationError)/i.test(error.message)) throw error;
          }
        }
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}
