import { convertValue } from './config.mjs';
import {
  CIP_CLASS,
  CIP_TYPE,
  buildPcccMaskedBitWrite,
  buildPcccTypedWrite,
  buildWriteTagRequest,
  encodeCipAtomicValue,
  mergeTypeToDefaultCipType,
  parsePcccAddress,
} from './eipCipCodec.mjs';
import { EipClient, EipRequestError } from './eipClient.mjs';
import { openEipTransport } from './eipEncapsulation.mjs';

const VALID_FAMILIES = new Set(['auto', 'logix', 'pccc', 'cip']);
const CIP_TYPE_BY_NAME = Object.freeze({
  BOOL: CIP_TYPE.BOOL,
  SINT: CIP_TYPE.SINT,
  INT: CIP_TYPE.INT,
  DINT: CIP_TYPE.DINT,
  USINT: CIP_TYPE.USINT,
  UINT: CIP_TYPE.UINT,
  UDINT: CIP_TYPE.UDINT,
  REAL: CIP_TYPE.REAL,
  LREAL: CIP_TYPE.LREAL,
  STRING: CIP_TYPE.STRING,
});
const CIP_NAME_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CIP_TYPE_BY_NAME).map(([k, v]) => [v, k]))
);
function resolveCipDataType(val, addressMode = 'cip') {
  if (Number.isInteger(val)) return val;
  if (typeof val === 'string') {
    const key = val.trim().toUpperCase();
    if (!key || key === 'AUTO') return undefined;
    if (key === 'STRING') return addressMode === 'symbolic' ? CIP_TYPE.LOGIX_STRING : CIP_TYPE.STRING;
    return CIP_TYPE_BY_NAME[key];
  }
  return undefined;
}
function cipTypeCodeToName(val) {
  if (typeof val === 'string' && Object.hasOwn(CIP_TYPE_BY_NAME, val.trim().toUpperCase())) return val.trim().toUpperCase();
  if (Number.isInteger(val)) {
    if (val === 0x02A0 || val === 0x0FCE) return 'STRING';
    return CIP_NAME_BY_CODE[val];
  }
  return undefined;
}
const INTEGER_BOUNDS = Object.freeze({
  int16: [-32768, 32767],
  uint16: [0, 65535],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
});

export function eipPointKey(driverFields) {
  if (!driverFields || typeof driverFields !== 'object') return undefined;
  const mode = driverFields.addressMode;
  if (mode === 'symbolic' || (!mode && typeof driverFields.tagName === 'string' && driverFields.tagName.trim())) {
    const tag = String(driverFields.tagName ?? '').trim();
    return tag ? `tag:${tag}` : undefined;
  }
  if (mode === 'pccc' || (!mode && typeof driverFields.pcccAddress === 'string' && driverFields.pcccAddress.trim())) {
    const rawAddr = String(driverFields.pcccAddress ?? '').trim();
    if (!rawAddr) return undefined;
    try {
      return `pccc:${parsePcccAddress(rawAddr).address}`;
    } catch {
      return `pccc:${rawAddr.toUpperCase()}`;
    }
  }
  if (
    mode === 'cip' ||
    (!mode &&
      Number.isInteger(driverFields.cipClass) &&
      Number.isInteger(driverFields.cipInstance) &&
      Number.isInteger(driverFields.cipAttribute))
  ) {
    if (
      !Number.isInteger(driverFields.cipClass) ||
      !Number.isInteger(driverFields.cipInstance) ||
      !Number.isInteger(driverFields.cipAttribute)
    ) {
      return undefined;
    }
    return `cip:${driverFields.cipClass}:${driverFields.cipInstance}:${driverFields.cipAttribute}`;
  }
  return undefined;
}

function pointSpec(mapping) {
  const fields = mapping?.driverFields ?? {};
  let addressMode = fields.addressMode;
  if (!addressMode) {
    if (typeof fields.tagName === 'string' && fields.tagName.trim()) addressMode = 'symbolic';
    else if (typeof fields.pcccAddress === 'string' && fields.pcccAddress.trim()) addressMode = 'pccc';
    else if (Number.isInteger(fields.cipClass)) addressMode = 'cip';
  }

  if (addressMode === 'symbolic') {
    const tagName = String(fields.tagName ?? '').trim();
    if (!tagName) throw new Error('Invalid EtherNet/IP symbolic mapping: tagName is required.');
    return {
      addressMode: 'symbolic',
      tagName,
      cipDataType: resolveCipDataType(fields.cipDataType, 'symbolic'),
      type: mapping.type,
    };
  }

  if (addressMode === 'pccc') {
    const pcccAddress = String(fields.pcccAddress ?? '').trim();
    if (!pcccAddress) throw new Error('Invalid EtherNet/IP PCCC mapping: pcccAddress is required.');
    const parsed = parsePcccAddress(pcccAddress);
    return {
      addressMode: 'pccc',
      pcccAddress: parsed.address,
      parsed,
      type: mapping.type,
    };
  }

  if (addressMode === 'cip') {
    const { cipClass, cipInstance, cipAttribute, cipDataType } = fields;
    if (
      !Number.isInteger(cipClass) || cipClass < 0 || cipClass > 0xFFFF ||
      !Number.isInteger(cipInstance) || cipInstance < 0 || cipInstance > 0xFFFF ||
      !Number.isInteger(cipAttribute) || cipAttribute < 0 || cipAttribute > 0xFFFF
    ) {
      throw new Error('Invalid EtherNet/IP CIP mapping: cipClass, cipInstance, and cipAttribute must be integers 0..65535.');
    }
    return {
      addressMode: 'cip',
      cipClass,
      cipInstance,
      cipAttribute,
      cipDataType: resolveCipDataType(cipDataType, 'cip'),
      type: mapping.type,
    };
  }

  throw new Error('Invalid EtherNet/IP mapping: missing or unsupported addressMode.');
}

function browseNode(point) {
  let driverFields;
  const cipTypeName = cipTypeCodeToName(point.cipDataType);
  if (point.addressMode === 'symbolic') {
    driverFields = {
      addressMode: 'symbolic',
      tagName: point.tagName,
      ...(cipTypeName ? { cipDataType: cipTypeName } : {}),
    };
  } else if (point.addressMode === 'pccc') {
    driverFields = {
      addressMode: 'pccc',
      pcccAddress: point.pcccAddress,
    };
  } else {
    driverFields = {
      addressMode: 'cip',
      cipClass: point.cipClass,
      cipInstance: point.cipInstance,
      cipAttribute: point.cipAttribute,
      ...(cipTypeName ? { cipDataType: cipTypeName } : {}),
    };
  }

  const nodeId = eipPointKey(driverFields);
  const displayName = point.name ?? point.tagName ?? point.pcccAddress ?? nodeId;
  const type = point.type ?? 'number';
  const readable = point.readable !== false;
  const writable = point.writable === true;
  const access = point.access ?? (readable ? (writable ? 'read-write' : 'read') : writable ? 'write' : 'unavailable');
  const value = readable && type === 'boolean' && point.value !== undefined ? Boolean(point.value) : point.value;

  return {
    nodeId,
    displayName,
    type,
    readable,
    writable,
    access,
    writeEnabled: writable,
    value,
    ...(point.units ? { units: point.units } : {}),
    ...driverFields,
    driverFields,
  };
}

function prepareWriteValue(mapping, value, spec) {
  if (mapping.type === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new Error('An EtherNet/IP boolean write requires true or false.');
    }
    return value;
  }

  if (mapping.type === 'string') {
    if (typeof value !== 'string') {
      throw new Error('An EtherNet/IP string write requires a string value.');
    }
    return value;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('An EtherNet/IP numeric write requires a finite number.');
  }

  if (mapping.writeMin !== undefined && value < mapping.writeMin) {
    throw new Error('Value is outside the approved engineering range.');
  }
  if (mapping.writeMax !== undefined && value > mapping.writeMax) {
    throw new Error('Value is outside the approved engineering range.');
  }

  const scale = mapping.scale ?? 1;
  const offset = mapping.offset ?? 0;
  const raw = (value - offset) / scale;
  if (!Number.isFinite(raw)) {
    throw new Error('Invalid EtherNet/IP write scaling.');
  }

  const bounds = INTEGER_BOUNDS[mapping.type];
  if (bounds) {
    const rounded = Math.round(raw);
    if (Math.abs(raw - rounded) > 1e-6) {
      throw new Error(`An EtherNet/IP ${mapping.type} write requires a whole integer value.`);
    }
    if (rounded < bounds[0] || rounded > bounds[1]) {
      throw new Error(`Raw value ${rounded} is outside ${mapping.type} range (${bounds[0]}..${bounds[1]}).`);
    }
    return rounded;
  }

  if (mapping.type === 'float32' || spec.cipDataType === CIP_TYPE.REAL || spec.parsed?.fileType === 'F') {
    return Math.fround(raw);
  }

  return raw;
}

function formatReadValue(raw, mapping) {
  if (mapping.type === 'string' && typeof raw === 'string') {
    return raw.slice(0, 4096);
  }
  return convertValue(raw, mapping);
}

function valuesMatch(rawRequested, rawActual, type, cipDataType) {
  if (type === 'boolean' || type === 'string') {
    return rawRequested === rawActual;
  }
  if (typeof rawRequested === 'number' && typeof rawActual === 'number') {
    if (type === 'float32' || cipDataType === CIP_TYPE.REAL) {
      return Math.fround(rawRequested) === Math.fround(rawActual) ||
        Math.abs(rawRequested - rawActual) <= 1e-5 * Math.max(1, Math.abs(rawRequested));
    }
    if (type === 'number') {
      return Math.abs(rawRequested - rawActual) <= 1e-5 * Math.max(1, Math.abs(rawRequested));
    }
    return rawRequested === rawActual;
  }
  return rawRequested === rawActual;
}

export async function openEthernetIpDriver(device, mappings, receive, signal, dependencies = {}) {
  const host = device?.host;
  const port = device?.port ?? 44818;
  const timeoutMs = device?.timeoutMs ?? 3000;
  const driverConfig = device?.driverConfig ?? {};
  const slot = driverConfig.slot ?? device?.slot ?? 0;
  const deviceFamily = driverConfig.deviceFamily ?? device?.deviceFamily ?? 'auto';

  if (typeof host !== 'string' || !host.trim()) {
    throw new Error('EtherNet/IP device host is required.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('EtherNet/IP TCP port must be an integer from 1 to 65535.');
  }
  if (!Number.isInteger(slot) || slot < -1 || slot > 31) {
    throw new Error('EtherNet/IP backplane slot must be an integer from -1 to 31.');
  }
  if (!VALID_FAMILIES.has(deviceFamily)) {
    throw new Error(`Invalid EtherNet/IP deviceFamily "${deviceFamily}".`);
  }

  signal?.throwIfAborted();
  const closeController = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, closeController.signal]) : closeController.signal;

  const transport = await (dependencies.openEipTransport ?? openEipTransport)(
    { host, port, timeoutMs },
    lifetime,
    dependencies,
  );

  let client;
  try {
    const ClientCtor = dependencies.EipClient ?? EipClient;
    client = new ClientCtor(transport, { slot, deviceFamily, timeoutMs });
  } catch (error) {
    await transport.close();
    throw error;
  }

  let closing;
  const onAbort = () => { void close().catch(() => {}); };
  const close = () => {
    signal?.removeEventListener('abort', onAbort);
    closeController.abort(new Error('EtherNet/IP connection closed.'));
    closing ??= Promise.resolve().then(() => client.close());
    return closing;
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await client.connect(lifetime);
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,

    async browse({ signal: reqSignal } = {}) {
      const browseSignal = reqSignal ? AbortSignal.any([reqSignal, lifetime]) : lifetime;
      const scan = await client.browse(browseSignal);
      return {
        identity: { ...(scan.identity ?? {}), family: scan.family },
        family: scan.family,
        nodes: scan.points.map(browseNode),
        warnings: scan.warnings ?? [],
      };
    },

    async poll({ shouldYield } = {}) {
      lifetime.throwIfAborted();
      // Read mappings dynamically each cycle so preview mappings appended by manager.mjs are polled.
      const readable = mappings.filter((mapping) => mapping.enabled !== false && mapping.access !== 'write');
      if (!readable.length) {
        await client.ping(lifetime);
        return;
      }

      let received = 0;
      let firstFailure;
      for (const mapping of readable) {
        if (shouldYield?.()) break;
        try {
          const spec = pointSpec(mapping);
          const raw = await client.readPoint(spec, lifetime);
          lifetime.throwIfAborted();
          receive(mapping, formatReadValue(raw, mapping));
          received++;
        } catch (error) {
          lifetime.throwIfAborted();
          receive(mapping, undefined, error.message);
          if (!(error instanceof EipRequestError && error.outcome === 'rejected')) {
            firstFailure ??= error;
          }
        }
      }
      if (!received && firstFailure) throw firstFailure;
    },

    async write(mapping, value, authorize) {
      if (
        mapping.enabled === false ||
        mapping.writeEnabled !== true ||
        !['write', 'read-write'].includes(mapping.access)
      ) {
        throw new Error('This EtherNet/IP mapping does not permit writes.');
      }
      if (typeof authorize !== 'function') {
        throw new Error('EtherNet/IP write authorization is required.');
      }

      const spec = pointSpec(mapping);

      // PCCC read-only safety: never allow writes to physical inputs (I:) or status (S:) or status bits.
      if (spec.addressMode === 'pccc' && spec.parsed?.readOnly) {
        throw new Error(`PCCC address "${spec.pcccAddress}" is read-only and cannot be written.`);
      }

      // Validate value type, engineering limits, and scaling BEFORE authorization.
      let raw = prepareWriteValue(mapping, value, spec);

      // For read-write symbolic tags without explicit cipDataType, resolve native CIP type before authorize().
      let writeSpec = spec;
      if (spec.addressMode === 'symbolic' && spec.cipDataType === undefined && mapping.access === 'read-write') {
        const preRead = await client.readPointWithType(spec, lifetime);
        lifetime.throwIfAborted();
        if (Number.isInteger(preRead.cipDataType)) {
          writeSpec = { ...spec, cipDataType: preRead.cipDataType };
          raw = prepareWriteValue(mapping, value, writeSpec);
        }
      }

      // Enforce CIP Parameter Object (Class 0x0F) read-only descriptor bit BEFORE authorize().
      if (writeSpec.addressMode === 'cip' && writeSpec.cipClass === CIP_CLASS.PARAMETER && writeSpec.cipAttribute === 1) {
        const paramReadOnly = await client.isParameterReadOnly(writeSpec.cipInstance, lifetime);
        lifetime.throwIfAborted();
        if (paramReadOnly) {
          throw new Error(`CIP Parameter instance ${writeSpec.cipInstance} is read-only.`);
        }
      }

      // Pre-validate exact wire encoding (type widths, integer ranges, string byte lengths) BEFORE authorize().
      if (writeSpec.addressMode === 'symbolic') {
        const tc = Number.isInteger(writeSpec.cipDataType) ? writeSpec.cipDataType : mergeTypeToDefaultCipType(writeSpec.type);
        buildWriteTagRequest(writeSpec.tagName, tc, raw, 1);
      } else if (writeSpec.addressMode === 'pccc') {
        if (writeSpec.parsed.bitIndex !== null) buildPcccMaskedBitWrite(writeSpec.parsed, Boolean(raw), 1);
        else buildPcccTypedWrite(writeSpec.parsed, raw, 1);
      } else if (writeSpec.addressMode === 'cip') {
        const tc = Number.isInteger(writeSpec.cipDataType) ? writeSpec.cipDataType : mergeTypeToDefaultCipType(writeSpec.type);
        encodeCipAtomicValue(tc, raw);
      }

      await authorize();
      lifetime.throwIfAborted();

      // Single transmission — NEVER automatically retry a write command!
      try {
        await client.writePoint(writeSpec, raw, lifetime);
      } catch (error) {
        if (error instanceof EipRequestError && error.outcome === 'unknown') {
          error.writeUnconfirmed = true;
          if (!lifetime.aborted) receive(mapping, undefined, error.message);
        }
        throw error;
      }

      if (mapping.access === 'write') {
        return { acknowledged: true, verified: false };
      }

      // Post-write readback verification for read-write points
      try {
        const present = await client.readPoint(writeSpec, lifetime);
        lifetime.throwIfAborted();
        const actual = formatReadValue(present, mapping);
        receive(mapping, actual);
        const verified = valuesMatch(raw, present, mapping.type, writeSpec.cipDataType);
        return { acknowledged: true, verified, actual };
      } catch (error) {
        const readbackError = String(error.message ?? error).slice(0, 300);
        if (!lifetime.aborted) receive(mapping, undefined, error.message);
        return { acknowledged: true, verified: false, actual: undefined, readbackError };
      }
    },
  };
}
