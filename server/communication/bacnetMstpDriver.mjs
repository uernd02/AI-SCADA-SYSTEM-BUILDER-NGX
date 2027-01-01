import {setTimeout as sleep} from 'node:timers/promises';
import {convertValue} from './config.mjs';
import {MstpClient, MstpRequestError, usesBacnetText} from './bacnetMstpClient.mjs';
import {openMstpLink} from './bacnetMstpLink.mjs';

const binaryTypes = new Set([3, 4, 5]);

function objectAddress(mapping) {
  const {objectType: type, objectInstance: instance, propertyId = 85} = mapping.driverFields;
  if (!Number.isInteger(type) || type < 0 || type > 1023 || !Number.isInteger(instance) || instance < 0 ||
      instance >= 0x3fffff || propertyId !== 85) throw new Error('Invalid BACnet Present_Value mapping.');
  return {type, instance, tag:mapping.driverFields.applicationTag};
}

function browseNode(point) {
  if (point.index !== undefined) return {nodeId:'index:' + point.index, displayName:point.name,
    readable:false,writable:false,commandable:false,access:'unavailable',error:point.error};
  const nodeId = point.type + ':' + point.instance;
  const type = point.tag === undefined ? undefined : binaryTypes.has(point.type) || point.tag === 1
    ? 'boolean' : usesBacnetText(point.tag) ? 'string' : ({2:'uint32',3:'int32',9:'uint32'}[point.tag] ?? 'number');
  const driverFields = {objectType:point.type, objectInstance:point.instance, propertyId:85, priority:16};
  if (Number.isInteger(point.tag)) driverFields.applicationTag = point.tag;
  const readable = point.readable, writable = point.commandable;
  const access = readable ? (writable ? 'read-write' : 'read') : writable ? 'write' : 'unavailable';
  const value = readable && type === 'boolean' ? Boolean(point.value) : point.value;
  return {nodeId, displayName:point.name, type, readable, writable, access, commandable:writable,
    ...(writable ? {writeMode:'priority'} : {}), value, units:point.units, error:point.error, ...driverFields, driverFields};
}

function rawWriteValue(mapping, value, point) {
  if (value === null) return null;
  if (usesBacnetText(point.tag)) {
    if (mapping.type !== 'string' || typeof value !== 'string') throw new Error('A BACnet text representation is required.');
    return value;
  }
  if (binaryTypes.has(point.type) || point.tag === 1) {
    if (mapping.type !== 'boolean' || typeof value !== 'boolean') throw new Error('A BACnet binary command requires true or false.');
    return point.tag === 1 ? value : Number(value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('A finite BACnet numeric command is required.');
  if (value < mapping.writeMin || value > mapping.writeMax) throw new Error('Value is outside the approved engineering range.');
  const raw = (value - mapping.offset) / mapping.scale;
  if (!Number.isFinite(raw)) throw new Error('Invalid BACnet write scaling.');
  return point.tag === 4 ? Math.fround(raw) : raw;
}

export async function openBacnetMstpDriver(device, mappings, receive, signal, dependencies = {}) {
  const {localMac, targetMac, deviceInstance} = device.driverConfig;
  if (!Number.isInteger(localMac) || localMac < 0 || localMac > 127 ||
      !Number.isInteger(targetMac) || targetMac < 0 || targetMac > 254 || localMac === targetMac)
    throw new Error('BACnet requires distinct local and target MS/TP station addresses.');
  if (!Number.isInteger(deviceInstance) || deviceInstance < 0 || deviceInstance >= 0x3fffff)
    throw new Error('Invalid BACnet Device Instance.');
  if (device.dataBits !== 8 || device.stopBits !== 1 || device.parity !== 'none')
    throw new Error('BACnet MS/TP requires 8 data bits, no parity and 1 stop bit.');
  signal?.throwIfAborted();
  const closeController = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, closeController.signal]) : closeController.signal;
  const link = await (dependencies.openMstpLink ?? openMstpLink)(
    {port:device.serialPath, baudRate:device.baudRate, localMac}, signal);
  let client;
  try {
    client = new MstpClient(link, device.timeoutMs);
  } catch (error) {
    await link.close();
    throw error;
  }
  let closing;
  const close = () => {
    signal?.removeEventListener('abort', onAbort);
    closeController.abort(new Error('BACnet connection closed.'));
    closing ??= client.close();
    return closing;
  };
  const onAbort = () => { void close().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, {once:true});
  try {
    await client.verify(targetMac, deviceInstance, lifetime);
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    async browse({offset, limit, signal:requestSignal} = {}) {
      const signal = requestSignal ? AbortSignal.any([requestSignal, lifetime]) : lifetime;
      const identity = await client.identify(targetMac, deviceInstance, signal);
      const scan = await client.points(identity, {signal, offset, limit});
      return {identity, nodes:scan.points.map(browseNode), warnings:scan.warnings, objectCount:scan.objectCount,
        scanned:scan.scanned, nextOffset:scan.nextOffset};
    },
    async poll() {
      lifetime.throwIfAborted();
      const readable = mappings.filter(mapping => mapping.enabled !== false && mapping.access !== 'write');
      if (!readable.length) {
        await client.verify(targetMac, deviceInstance, lifetime);
        return;
      }
      let received = 0, firstFailure;
      for (const mapping of readable) {
        try {
          const raw = await client.read(targetMac, objectAddress(mapping), lifetime);
          lifetime.throwIfAborted();
          // Even a single MS/TP frame may expand to more than 4096 characters
          // when a constructed value is displayed with its BACnet type information.
          receive(mapping, mapping.type === 'string' && typeof raw === 'string' ? raw : convertValue(raw, mapping));
          received++;
        } catch (error) {
          lifetime.throwIfAborted();
          receive(mapping, undefined, error.message);
          if (!(error instanceof MstpRequestError && error.outcome === 'rejected')) firstFailure ??= error;
        }
      }
      if (!received && firstFailure) throw firstFailure;
    },
    async write(mapping, value, authorize, selectedPriority) {
      if (mapping.enabled === false || mapping.writeEnabled !== true || !['write','read-write'].includes(mapping.access))
        throw new Error('This BACnet mapping does not permit writes.');
      if (typeof authorize !== 'function') throw new Error('BACnet write authorization is required.');
      const target = objectAddress(mapping);
      const writeMode = mapping.bacnetWriteMode ?? 'priority';
      const writeOnly = mapping.access === 'write';
      const priority = writeMode === 'priority' ? (selectedPriority ?? mapping.driverFields.priority ?? 16) : undefined;
      await client.verify(targetMac, deviceInstance, lifetime);
      const point = await client.commandPoint(targetMac, target, lifetime, {
        writeMode, writeOnly, applicationTag:mapping.driverFields.applicationTag});
      const raw = rawWriteValue(mapping, value, point);
      if (!writeOnly) receive(mapping, convertValue(point.value, mapping));
      await authorize();
      lifetime.throwIfAborted();
      try {
        await client.write(targetMac, point, raw, priority, lifetime);
      } catch (error) {
        if (error instanceof MstpRequestError && error.outcome === 'unknown') {
          error.writeUnconfirmed = true;
          if (!lifetime.aborted) receive(mapping, undefined, error.message);
        }
        throw error;
      }
      const readback = async () => {
        const result = {acknowledged:true, verified:false, ...(priority === undefined ? {} : {priority})};
        if (priority !== undefined) {
          try {
            const slot = await client.priorityValue(targetMac, point, priority, lifetime);
            result.slotValue = slot === null ? null : convertValue(slot, mapping);
            result.priorityVerified = slot === raw;
          } catch (error) {
            result.slotError = String(error.message).slice(0, 300);
          }
        }
        if (writeOnly) return {result};
        try {
          const present = await client.read(targetMac, point, lifetime);
          lifetime.throwIfAborted();
          result.actual = convertValue(present, mapping);
          receive(mapping, result.actual);
          result.verified = (priority === undefined || result.priorityVerified === true) && (raw === null || present === raw);
          return {result,present};
        } catch (error) {
          result.readbackError = String(error.message).slice(0, 300);
          if (!lifetime.aborted) receive(mapping, undefined, error.message);
          return {result};
        }
      };
      let {result,present} = await readback();
      if (!result.verified && !result.slotError && !result.readbackError &&
          (!writeOnly || result.priorityVerified === false) && !lifetime.aborted) {
        // Give the controller time to apply its command. Only repeat reads after the ACK.
        await sleep(600, undefined, {signal:lifetime}).catch(() => {});
        ({result,present} = await readback());
      }
      if (result.priorityVerified && raw !== null && present !== undefined && present !== raw) {
        const diagnosticSignal = AbortSignal.any([lifetime, AbortSignal.timeout(2500)]);
        try {
          for (let slot = 1; slot < priority; slot++) {
            const higher = await client.priorityValue(targetMac, point, slot, diagnosticSignal);
            if (higher !== null) {
              result.higherPriority = slot;
              result.higherValue = convertValue(higher, mapping);
              break;
            }
          }
        } catch (error) {
          result.priorityScanError = String(error.message).slice(0, 300);
        }
      }
      return result;
    },
  };
}
