// Thin MERGE SCADA Adapter Layer for IEEE 1815 DNP3 (TCP/IP and Serial RS-485).

import { convertValue } from './config.mjs';
import { Dnp3Client, Dnp3RequestError } from './dnp3Client.mjs';
import { encodeAnalogOutObject, encodeCrobObject, formatIinErrors } from './dnp3Frame.mjs';
import { openDnp3SerialLink, openDnp3TcpLink } from './dnp3Link.mjs';

const VALID_GROUPS = new Set(['BI', 'BO', 'AI', 'AO', 'CI']);
const WRITABLE_GROUPS = new Set(['BO', 'AO']);
const GROUP_ORDER = { BI: 0, BO: 1, AI: 2, AO: 3, CI: 4 };
const GROUP_LABELS = {
  BI: 'Binary Input',
  BO: 'Binary Output',
  AI: 'Analog Input',
  AO: 'Analog Output',
  CI: 'Counter Input',
};

/**
 * Compute canonical DNP3 point key ("BI:0", "BO:0", "AI:0", "AO:0", "CI:0") from driverFields.
 * @param {{ pointGroup: string, pointIndex: number }} driverFields
 * @returns {string}
 */
export function dnp3PointKey(driverFields) {
  if (!driverFields || typeof driverFields !== 'object') return undefined;
  const group = String(driverFields.pointGroup ?? '').trim().toUpperCase();
  const index = Number(driverFields.pointIndex);
  if (!VALID_GROUPS.has(group) || !Number.isInteger(index) || index < 0 || index > 65535) return undefined;
  return `${group}:${index}`;
}

function defaultControlVariationForPoint(point) {
  if (point.group === 'BO') return 'latch';
  if (point.group === 'AO') {
    if (point.variation === 1) return 'int32';
    if (point.variation === 2) return 'int16';
    if (point.variation === 3) return 'float32';
    if (point.variation === 4) return 'float64';
    if (point.dataType === 'int32') return 'int32';
    if (point.dataType === 'float32') return 'float32';
    if (point.dataType === 'number') return 'float64';
    return 'int16';
  }
  return undefined;
}

function toBrowseNode(point) {
  const groupLabel = GROUP_LABELS[point.group] ?? point.group;
  const controlVariation = defaultControlVariationForPoint(point);
  const driverFields = {
    pointGroup: point.group,
    pointIndex: point.index,
    ...(controlVariation !== undefined ? { controlVariation } : {}),
    ...(point.group === 'BO' ? { pulseOnMs: 100, pulseOffMs: 0 } : {}),
  };
  return {
    nodeId: point.key,
    displayName: `${groupLabel} ${point.index} (${point.key})`,
    type: point.dataType,
    readable: true,
    writable: point.writable,
    access: point.writable ? 'read-write' : 'read',
    writeEnabled: point.writable,
    value: point.value,
    driverFields,
  };
}

function resolveAnalogWriteVariation(mapping) {
  const configured = mapping.driverFields?.controlVariation;
  if (configured !== undefined && configured !== null && configured !== '' && String(configured).trim().toLowerCase() !== 'auto') {
    const key = String(configured).trim().toLowerCase();
    if (key === '1' || key === 'int32' || key === 'i32' || key === 'ao-int32') return 1;
    if (key === '2' || key === 'int16' || key === 'i16' || key === 'ao-int16') return 2;
    if (key === '3' || key === 'float32' || key === 'f32' || key === 'ao-float32') return 3;
    if (key === '4' || key === 'float64' || key === 'f64' || key === 'number' || key === 'ao-float64') return 4;
    throw new Error(`Unsupported DNP3 Analog Output controlVariation: ${configured}`);
  }
  if (mapping.type === 'int32') return 1;
  if (mapping.type === 'int16') return 2;
  if (mapping.type === 'float32') return 3;
  if (mapping.type === 'number' || mapping.type === 'float64') return 4;
  return 2;
}

function prepareWriteCommand(mapping, value) {
  if (mapping.enabled === false || mapping.writeEnabled !== true || !['write', 'read-write'].includes(mapping.access)) {
    throw new Error('This DNP3 mapping does not permit writes.');
  }
  const key = dnp3PointKey(mapping.driverFields);
  if (!key) {
    throw new Error('Invalid DNP3 point mapping (expected pointGroup BI/BO/AI/AO/CI and pointIndex 0..65535).');
  }
  const pointGroup = String(mapping.driverFields.pointGroup).trim().toUpperCase();
  const pointIndex = Number(mapping.driverFields.pointIndex);

  if (!WRITABLE_GROUPS.has(pointGroup)) {
    throw new Error(`DNP3 point ${key} (${pointGroup}) is read-only; only BO and AO points are writable.`);
  }

  if (pointGroup === 'BO') {
    if (mapping.type && mapping.type !== 'boolean') {
      throw new Error('DNP3 Binary Output mapping must have boolean data type.');
    }
    if (typeof value !== 'boolean') {
      throw new Error('A DNP3 Binary Output command requires true or false.');
    }
    const controlVariation = mapping.driverFields.controlVariation ?? 'latch';
    const pulseOnMs = mapping.driverFields.pulseOnMs ?? 100;
    const pulseOffMs = mapping.driverFields.pulseOffMs ?? 0;
    // Pre-validate CROB parameters before authorization
    encodeCrobObject(pointIndex, value, { controlVariation, pulseOnMs, pulseOffMs });
    return { key, pointGroup, pointIndex, rawValue: value, crobOpts: { controlVariation, pulseOnMs, pulseOffMs } };
  }

  // Analog Output (AO)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('A finite numeric value is required for DNP3 Analog Output writes.');
  }
  if (mapping.writeMin !== undefined && value < mapping.writeMin) {
    throw new Error('Value is outside the approved engineering range (below writeMin).');
  }
  if (mapping.writeMax !== undefined && value > mapping.writeMax) {
    throw new Error('Value is outside the approved engineering range (above writeMax).');
  }

  const scale = mapping.scale ?? 1;
  const offset = mapping.offset ?? 0;
  const scaledRaw = (value - offset) / scale;
  if (!Number.isFinite(scaledRaw)) {
    throw new Error('Invalid DNP3 Analog Output write scaling.');
  }

  const variation = resolveAnalogWriteVariation(mapping);
  let rawValue = scaledRaw;
  if (variation === 1 || variation === 2) {
    const rounded = Math.round(scaledRaw);
    if (Math.abs(scaledRaw - rounded) > 1e-6) {
      throw new Error('DNP3 integer Analog Output requires a whole raw integer value.');
    }
    rawValue = rounded;
  } else if (variation === 3) {
    rawValue = Math.fround(scaledRaw);
  }

  // Pre-validate analog encoding & integer range before authorization
  encodeAnalogOutObject(pointIndex, rawValue, variation);
  return { key, pointGroup, pointIndex, rawValue, variation };
}

function readbackMatches(cmd, readbackRaw) {
  if (cmd.pointGroup === 'BO') {
    return Boolean(readbackRaw) === cmd.rawValue;
  }
  if (typeof readbackRaw !== 'number' || !Number.isFinite(readbackRaw)) return false;
  if (cmd.variation === 1 || cmd.variation === 2) {
    return readbackRaw === cmd.rawValue;
  }
  if (cmd.variation === 3) {
    return Math.fround(readbackRaw) === Math.fround(cmd.rawValue);
  }
  return Math.abs(readbackRaw - cmd.rawValue) <= 1e-9;
}

function validateDriverAddresses(device) {
  const cfg = device?.driverConfig ?? {};
  const masterAddress = Number(cfg.masterAddress ?? device?.masterAddress ?? 1);
  const outstationAddress = Number(cfg.outstationAddress ?? device?.outstationAddress);
  const controlMode = String(cfg.controlMode ?? device?.controlMode ?? 'direct').trim().toLowerCase();
  const timeoutMs = Number(device?.timeoutMs ?? 3000);

  if (!Number.isInteger(masterAddress) || masterAddress < 0 || masterAddress > 65519) {
    throw new Error('DNP3 masterAddress must be an integer from 0 to 65519.');
  }
  if (!Number.isInteger(outstationAddress) || outstationAddress < 0 || outstationAddress > 65519) {
    throw new Error('DNP3 outstationAddress must be an integer from 0 to 65519.');
  }
  if (masterAddress === outstationAddress) {
    throw new Error('DNP3 masterAddress and outstationAddress must differ.');
  }
  if (controlMode !== 'direct' && controlMode !== 'sbo') {
    throw new Error('DNP3 controlMode must be "direct" or "sbo".');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('DNP3 timeoutMs must be a positive number.');
  }

  return { masterAddress, outstationAddress, controlMode, timeoutMs };
}

async function openDnp3DriverWithLink(protocol, device, mappings, receive, signal, openLink) {
  const { masterAddress, outstationAddress, controlMode, timeoutMs } = validateDriverAddresses(device);
  signal?.throwIfAborted();

  const closeController = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, closeController.signal]) : closeController.signal;

  // Pass original `signal` to openLink so serialBus.claimExclusivePort registers against
  // CommunicationManager's exact AbortSignal (required by waitForSerialRelease).
  const link = await openLink(signal);
  let client;
  try {
    client = new Dnp3Client(link, { masterAddress, outstationAddress, controlMode, timeoutMs });
  } catch (error) {
    await link.close().catch(() => {});
    throw error;
  }

  let closing;
  const onAbort = () => { void close().catch(() => {}); };
  const close = () => {
    signal?.removeEventListener('abort', onAbort);
    if (!closeController.signal.aborted) {
      closeController.abort(new Error('DNP3 connection closed.'));
    }
    closing ??= client.close();
    return closing;
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  // Verify live outstation connectivity via initial Class 0 Integrity Poll
  try {
    await client.integrityPoll(lifetime);
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  return {
    close,

    async browse({ signal: reqSignal } = {}) {
      const browseSignal = reqSignal ? AbortSignal.any([reqSignal, lifetime]) : lifetime;
      const { points, iin } = await client.integrityPoll(browseSignal);
      const attrs = await client.readDeviceAttributes(browseSignal);

      const warnings = Array.isArray(points.warnings) ? [...points.warnings] : [];
      const iinDiagnostic = formatIinErrors(iin);
      if (iinDiagnostic) warnings.push(`Outstation IIN flags: ${iinDiagnostic}`);

      const sortedPoints = Object.values(points).sort((a, b) => {
        const grpDiff = (GROUP_ORDER[a.group] ?? 99) - (GROUP_ORDER[b.group] ?? 99);
        return grpDiff !== 0 ? grpDiff : a.index - b.index;
      });

      const identity = {
        protocol,
        masterAddress,
        outstationAddress,
        controlMode,
        ...(attrs?.vendor ? { vendor: attrs.vendor } : {}),
        ...(attrs?.product ? { product: attrs.product } : {}),
        ...(attrs?.serial ? { serial: attrs.serial } : {}),
        ...(attrs?.firmware ? { firmware: attrs.firmware } : {}),
        ...(attrs?.hardware ? { hardware: attrs.hardware } : {}),
      };

      return {
        identity,
        nodes: sortedPoints.map(toBrowseNode),
        warnings,
      };
    },

    async poll() {
      lifetime.throwIfAborted();
      const { points } = await client.integrityPoll(lifetime);
      lifetime.throwIfAborted();

      const readable = mappings.filter((m) => m.enabled !== false && m.access !== 'write');
      for (const mapping of readable) {
        try {
          const key = dnp3PointKey(mapping.driverFields);
  if (!key) {
    throw new Error('Invalid DNP3 point mapping (expected pointGroup BI/BO/AI/AO/CI and pointIndex 0..65535).');
  }
          const point = points[key];
          if (!point) {
            receive(mapping, undefined, `DNP3 point ${key} not present in outstation snapshot.`);
            continue;
          }
          receive(mapping, convertValue(point.value, mapping));
        } catch (error) {
          receive(mapping, undefined, error.message);
        }
      }
    },

    async write(mapping, value, authorize) {
      lifetime.throwIfAborted();
      if (typeof authorize !== 'function') {
        throw new Error('DNP3 write authorization callback is required.');
      }

      // 1. Validate writability, type, engineering bounds & wire encoding BEFORE authorize()
      const cmd = prepareWriteCommand(mapping, value);

      // 2. Authorize immediately before wire transmit
      await authorize();
      lifetime.throwIfAborted();

      // 3. Single-attempt wire transmit (NEVER retry writes)
      try {
        if (cmd.pointGroup === 'BO') {
          await client.writeBinary(cmd.pointIndex, cmd.rawValue, cmd.crobOpts, lifetime);
        } else {
          await client.writeAnalog(cmd.pointIndex, cmd.rawValue, cmd.variation, {}, lifetime);
        }
      } catch (error) {
        if (error instanceof Dnp3RequestError && error.outcome === 'unknown') {
          error.writeUnconfirmed = true;
          if (!lifetime.aborted) receive(mapping, undefined, error.message);
        }
        throw error;
      }

      // 4. Post-write readback verification for read-write points
      if (mapping.access === 'write') {
        return { acknowledged: true, verified: false, actual: undefined };
      }

      try {
        const { points } = await client.integrityPoll(lifetime);
        lifetime.throwIfAborted();
        const point = points[cmd.key];
        if (!point) {
          const readbackError = `DNP3 point ${cmd.key} not present in post-write readback.`;
          receive(mapping, undefined, readbackError);
          return { acknowledged: true, verified: false, actual: undefined, readbackError };
        }
        const actual = convertValue(point.value, mapping);
        receive(mapping, actual);
        const verified = readbackMatches(cmd, point.value);
        return { acknowledged: true, verified, actual };
      } catch (error) {
        const readbackError = String(error?.message ?? error).slice(0, 300);
        if (!lifetime.aborted) receive(mapping, undefined, readbackError);
        return { acknowledged: true, verified: false, actual: undefined, readbackError };
      }
    },
  };
}

/**
 * Open a MERGE SCADA DNP3 over TCP/IP driver instance.
 */
export async function openDnp3TcpDriver(device, mappings, receive, signal, dependencies = {}) {
  const openTcp = dependencies.openDnp3TcpLink ?? openDnp3TcpLink;
  return openDnp3DriverWithLink('dnp3-tcp', device, mappings, receive, signal, (linkSignal) =>
    openTcp(
      {
        host: device.host,
        port: device.port ?? 20000,
        timeoutMs: device.timeoutMs ?? 3000,
      },
      linkSignal,
      dependencies,
    ),
  );
}

/**
 * Open a MERGE SCADA DNP3 Serial (RS-485) driver instance.
 */
export async function openDnp3SerialDriver(device, mappings, receive, signal, dependencies = {}) {
  const openSerial = dependencies.openDnp3SerialLink ?? openDnp3SerialLink;
  const turnaroundMs = Number(device?.driverConfig?.turnaroundMs ?? device?.turnaroundMs ?? 0);
  return openDnp3DriverWithLink('dnp3-serial', device, mappings, receive, signal, (linkSignal) =>
    openSerial(
      {
        serialPath: device.serialPath,
        baudRate: device.baudRate ?? 9600,
        parity: device.parity ?? 'none',
        dataBits: device.dataBits ?? 8,
        stopBits: device.stopBits ?? 1,
        timeoutMs: device.timeoutMs ?? 3000,
        turnaroundMs,
      },
      linkSignal,
      dependencies,
    ),
  );
}
