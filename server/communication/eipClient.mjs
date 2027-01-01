import {
  CIP_CLASS,
  CIP_SERVICE,
  CIP_TYPE,
  LOGIX_STRING_STRUCT_HANDLE,
  buildGetAttributeSingle,
  buildParameterObjectProbe,
  buildPcccCipRequest,
  buildPcccMaskedBitWrite,
  buildPcccTypedRead,
  buildPcccTypedWrite,
  buildReadTagRequest,
  buildSetAttributeSingle,
  buildSymbolBrowseRequest,
  buildWriteTagRequest,
  cipTypeToMergeType,
  decodeCipAtomicValue,
  encodeCipAtomicValue,
  mergeTypeToDefaultCipType,
  parseCipReply,
  parsePcccAddress,
  parsePcccReply,
  parseReadTagReply,
  parseSymbolBrowseReply,
  wrapUnconnectedSend,
} from './eipCipCodec.mjs';

const MAX_LOGIX_BROWSE_TAGS = 2000;
const MAX_LOGIX_BROWSE_PAGES = 200;
const MAX_LOGIX_INITIAL_READS = 64;
const MAX_CIP_PARAM_INSTANCES = 256;
const COMMON_ASSEMBLY_INSTANCES = [100, 101, 150, 151];

const PCCC_PROBE_FILES = [
  { prefix: 'I:0.', max: 4, kind: 'word', access: 'read' },
  { prefix: 'O:0.', max: 4, kind: 'word', access: 'read-write' },
  { prefix: 'B3:', max: 16, kind: 'word', access: 'read-write' },
  { prefix: 'N7:', max: 32, kind: 'word', access: 'read-write' },
  { prefix: 'F8:', max: 16, kind: 'word', access: 'read-write' },
  { prefix: 'T4:', max: 8, kind: 'timer', access: 'read-write' },
  { prefix: 'C5:', max: 8, kind: 'counter', access: 'read-write' },
  { prefix: 'S2:', max: 8, kind: 'word', access: 'read' },
];

const IDENTITY_ATTRS = [
  { attr: 1, name: 'Identity Vendor ID', cipDataType: CIP_TYPE.UINT, type: 'uint16' },
  { attr: 2, name: 'Identity Device Type', cipDataType: CIP_TYPE.UINT, type: 'uint16' },
  { attr: 3, name: 'Identity Product Code', cipDataType: CIP_TYPE.UINT, type: 'uint16' },
  { attr: 5, name: 'Identity Status', cipDataType: CIP_TYPE.WORD, type: 'uint16' },
  { attr: 6, name: 'Identity Serial Number', cipDataType: CIP_TYPE.UDINT, type: 'uint32' },
  { attr: 7, name: 'Identity Product Name', cipDataType: CIP_TYPE.SHORT_STRING, type: 'string' },
];

export class EipRequestError extends Error {
  outcome;
  generalStatus;
  extendedStatus;
  pcccStatus;
  pcccExtStatus;

  constructor(message, outcome = 'rejected', details = {}) {
    super(message);
    this.name = 'EipRequestError';
    this.outcome = outcome;
    if (details.generalStatus !== undefined) this.generalStatus = details.generalStatus;
    if (details.extendedStatus !== undefined) this.extendedStatus = details.extendedStatus;
    if (details.pcccStatus !== undefined) this.pcccStatus = details.pcccStatus;
    if (details.pcccExtStatus !== undefined) this.pcccExtStatus = details.pcccExtStatus;
  }
}

function inferCipDecode(data, spec) {
  if (Number.isInteger(spec.cipDataType)) {
    return {
      value: decodeCipAtomicValue(spec.cipDataType, data, 0),
      cipDataType: spec.cipDataType,
    };
  }
  if (spec.type === 'string') {
    if (data.length >= 1 && data[0] === data.length - 1) {
      return { value: decodeCipAtomicValue(CIP_TYPE.SHORT_STRING, data, 0), cipDataType: CIP_TYPE.SHORT_STRING };
    }
    return { value: data.toString('utf8').replace(/\0+$/g, ''), cipDataType: CIP_TYPE.STRING };
  }
  if (spec.type === 'boolean') {
    return { value: decodeCipAtomicValue(CIP_TYPE.BOOL, data, 0), cipDataType: CIP_TYPE.BOOL };
  }
  if (spec.type === 'int16' && data.length >= 2) {
    return { value: data.readInt16LE(0), cipDataType: CIP_TYPE.INT };
  }
  if (spec.type === 'uint16' && data.length >= 2) {
    return { value: data.readUInt16LE(0), cipDataType: CIP_TYPE.UINT };
  }
  if (spec.type === 'int32' && data.length >= 4) {
    return { value: data.readInt32LE(0), cipDataType: CIP_TYPE.DINT };
  }
  if (spec.type === 'uint32' && data.length >= 4) {
    return { value: data.readUInt32LE(0), cipDataType: CIP_TYPE.UDINT };
  }
  if (spec.type === 'float32' && data.length >= 4) {
    return { value: data.readFloatLE(0), cipDataType: CIP_TYPE.REAL };
  }
  if (data.length === 1) return { value: data.readUInt8(0), cipDataType: CIP_TYPE.USINT };
  if (data.length === 2) return { value: data.readUInt16LE(0), cipDataType: CIP_TYPE.UINT };
  if (data.length === 4) return { value: data.readUInt32LE(0), cipDataType: CIP_TYPE.UDINT };
  if (data.length === 8) return { value: data.readDoubleLE(0), cipDataType: CIP_TYPE.LREAL };
  return { value: data.toString('hex'), cipDataType: undefined };
}

export class EipClient {
  constructor(transport, { slot = 0, deviceFamily = 'auto', timeoutMs = 3000 } = {}) {
    if (!transport) throw new Error('EipClient requires an open EtherNet/IP transport.');
    this.transport = transport;
    this.slot = Number.isInteger(slot) ? slot : 0;
    this.requestedFamily = deviceFamily ?? 'auto';
    this.timeoutMs = timeoutMs;
    this.identity = null;
    this.family = null;
    this.useUnconnectedSend = this.slot >= 0;
    this.tns = 1;
    this.connected = false;
  }

  _nextTns() {
    this.tns = (this.tns % 0xFFFF) + 1;
    return this.tns;
  }

  async _sendCip(cipMessage, signal, { useRoute = this.useUnconnectedSend } = {}) {
    const wireMsg = useRoute && this.slot >= 0
      ? wrapUnconnectedSend(cipMessage, [0x01, this.slot])
      : cipMessage;

    let replyBuf;
    try {
      replyBuf = await this.transport.sendRRData(wireMsg, signal);
    } catch (error) {
      if (error.rejected) {
        throw new EipRequestError(error.message, 'rejected');
      }
      if (error.transmitted || error.uncertain) {
        throw new EipRequestError(error.message, 'unknown');
      }
      throw new EipRequestError(error.message, 'rejected');
    }

    let reply;
    try {
      reply = parseCipReply(replyBuf);
    } catch (error) {
      throw new EipRequestError(error.message, 'unknown');
    }

    if (useRoute && reply.service === CIP_SERVICE.UNCONNECTED_SEND && reply.generalStatus !== 0x00) {
      // Extended status 0x0204 = Unconnected Send Timed Out (bridge forwarded request; outcome uncertain).
      const isBackplaneTimeout = reply.generalStatus === 0x01 && reply.extendedStatus?.[0] === 0x0204;
      throw new EipRequestError(
        `CIP Unconnected Send routing error: ${reply.statusText}`,
        isBackplaneTimeout ? 'unknown' : 'rejected',
        { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
      );
    }
    return reply;
  }

  async _tryLogix(signal) {
    const req = buildSymbolBrowseRequest(0);
    const routes = this.slot >= 0 ? [true, false] : [false];

    for (const useRoute of routes) {
      try {
        const reply = await this._sendCip(req, signal, { useRoute });
        if (reply.generalStatus === 0x00 || reply.generalStatus === 0x06) {
          return { ok: true, useRoute };
        }
      } catch (error) {
        if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) {
          throw error;
        }
      }
    }
    return { ok: false, useRoute: false };
  }

  async _tryPccc(signal) {
    const probeAddrs = ['S2:0', 'N7:0', 'B3:0', 'I:0.0'];
    const routes = this.slot >= 0 ? [false, true] : [false];

    for (const useRoute of routes) {
      let sawPcccResponse = false;
      for (const addrStr of probeAddrs) {
        const parsed = parsePcccAddress(addrStr);
        const req = buildPcccCipRequest(buildPcccTypedRead(parsed, this._nextTns()));
        try {
          const reply = await this._sendCip(req, signal, { useRoute });
          if (reply.generalStatus !== 0x00) {
            // Class 0x67 / Service 0x4B not supported on this route
            break;
          }
          try {
            parsePcccReply(reply.data, parsed);
            return { ok: true, useRoute };
          } catch (pcccErr) {
            if (pcccErr.pcccStatus !== undefined) {
              // Target understood Execute PCCC (0x67/0x4B) and returned a structured PCCC status
              sawPcccResponse = true;
            }
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) {
            throw error;
          }
          break;
        }
      }
      if (sawPcccResponse) return { ok: true, useRoute };
    }
    return { ok: false, useRoute: false };
  }

  async _tryGenericCip(signal) {
    const routes = this.slot >= 0 ? [false, true] : [false];
    for (const useRoute of routes) {
      try {
        const reply = await this._sendCip(buildGetAttributeSingle(CIP_CLASS.IDENTITY, 1, 1), signal, { useRoute });
        if (reply.generalStatus === 0x00) {
          if (!this.identity) {
            this.identity = await this._readIdentityObject(signal, useRoute);
          }
          return { ok: true, useRoute };
        }
      } catch (error) {
        if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) {
          throw error;
        }
      }
    }
    return { ok: true, useRoute: false };
  }

  async _readIdentityObject(signal, useRoute) {
    const info = {};
    const tryAttr = async (attr, typeCode) => {
      try {
        const reply = await this._sendCip(buildGetAttributeSingle(CIP_CLASS.IDENTITY, 1, attr), signal, { useRoute });
        if (reply.generalStatus === 0x00) return decodeCipAtomicValue(typeCode, reply.data, 0);
      } catch (error) {
        if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
      }
      return undefined;
    };
    info.vendorId = await tryAttr(1, CIP_TYPE.UINT);
    info.deviceType = await tryAttr(2, CIP_TYPE.UINT);
    info.productCode = await tryAttr(3, CIP_TYPE.UINT);
    info.status = await tryAttr(5, CIP_TYPE.WORD);
    info.serialNumber = await tryAttr(6, CIP_TYPE.UDINT);
    info.productName = await tryAttr(7, CIP_TYPE.SHORT_STRING);
    return info;
  }

  async connect(signal) {
    signal?.throwIfAborted();
    try {
      this.identity = await this.transport.listIdentity(signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      this.identity = null;
    }

    await this.transport.registerSession(signal);

    if (this.requestedFamily === 'logix') {
      const res = await this._tryLogix(signal);
      if (!res.ok) {
        throw new Error('EtherNet/IP target did not respond to Logix Symbol Object (Class 0x6B / Service 0x55).');
      }
      this.family = 'logix';
      this.useUnconnectedSend = res.useRoute;
    } else if (this.requestedFamily === 'pccc') {
      const res = await this._tryPccc(signal);
      if (!res.ok) {
        throw new Error('EtherNet/IP target did not respond to PCCC over CIP (Class 0x67 / Service 0x4B).');
      }
      this.family = 'pccc';
      this.useUnconnectedSend = res.useRoute;
    } else if (this.requestedFamily === 'cip') {
      const res = await this._tryGenericCip(signal);
      this.family = 'cip';
      this.useUnconnectedSend = res.useRoute;
    } else {
      // Automatic detection: Logix Symbolic -> Legacy PCCC -> Generic ODVA CIP
      const logix = await this._tryLogix(signal);
      if (logix.ok) {
        this.family = 'logix';
        this.useUnconnectedSend = logix.useRoute;
      } else {
        const pccc = await this._tryPccc(signal);
        if (pccc.ok) {
          this.family = 'pccc';
          this.useUnconnectedSend = pccc.useRoute;
        } else {
          const cip = await this._tryGenericCip(signal);
          this.family = 'cip';
          this.useUnconnectedSend = cip.useRoute;
        }
      }
    }

    this.connected = true;
    return {
      family: this.family,
      identity: this.identity,
      useUnconnectedSend: this.useUnconnectedSend,
    };
  }

  async ping(signal) {
    if (this.family === 'pccc') {
      await this.readPoint({ addressMode: 'pccc', pcccAddress: 'S2:0' }, signal).catch(async (err) => {
        if (err instanceof EipRequestError && err.outcome === 'rejected') {
          await this.transport.listIdentity(signal);
          return;
        }
        throw err;
      });
      return;
    }
    try {
      await this._sendCip(buildGetAttributeSingle(CIP_CLASS.IDENTITY, 1, 1), signal);
    } catch (error) {
      if (error instanceof EipRequestError && error.outcome === 'rejected') {
        await this.transport.listIdentity(signal);
        return;
      }
      throw error;
    }
  }

  async browse(signal) {
    signal?.throwIfAborted();
    if (!this.connected) {
      throw new Error('EipClient is not connected.');
    }
    if (this.family === 'logix') return this._browseLogix(signal);
    if (this.family === 'pccc') return this._browsePccc(signal);
    return this._browseGenericCip(signal);
  }

  async _browseLogix(signal) {
    const points = [];
    const warnings = [];
    let startInstance = 0;
    let skippedStructs = 0;
    let skippedArrays = 0;

    for (let page = 0; page < MAX_LOGIX_BROWSE_PAGES && points.length < MAX_LOGIX_BROWSE_TAGS; page++) {
      signal?.throwIfAborted();
      const reply = await this._sendCip(buildSymbolBrowseRequest(startInstance), signal);
      if (reply.generalStatus !== 0x00 && reply.generalStatus !== 0x06) {
        if (page === 0) {
          throw new EipRequestError(`Logix tag browse failed: ${reply.statusText}`, 'rejected', {
            generalStatus: reply.generalStatus,
            extendedStatus: reply.extendedStatus,
          });
        }
        warnings.push(`Logix browse stopped early at instance ${startInstance}: ${reply.statusText}`);
        break;
      }

      const entries = parseSymbolBrowseReply(reply.data);
      for (const entry of entries) {
        if (points.length >= MAX_LOGIX_BROWSE_TAGS) break;
        if (entry.dimensions.length > 0) {
          skippedArrays++;
          continue;
        }
        const mergeType = entry.atomicType !== null ? cipTypeToMergeType(entry.atomicType) : undefined;
        if (!mergeType) {
          skippedStructs++;
          continue;
        }
        points.push({
          addressMode: 'symbolic',
          tagName: entry.name,
          name: entry.name,
          cipDataType: entry.atomicType,
          type: mergeType,
          access: 'read-write',
          readable: true,
          writable: true,
          value: undefined,
        });
      }

      if (reply.generalStatus !== 0x06) break;
      if (entries.lastInstanceId === undefined || entries.lastInstanceId < startInstance) break;
      startInstance = entries.lastInstanceId + 1;
    }

    if (skippedStructs > 0) warnings.push(`Skipped ${skippedStructs} complex UDT/structured tag(s); configure member paths explicitly.`);
    if (skippedArrays > 0) warnings.push(`Skipped ${skippedArrays} array tag(s); configure indexed elements (e.g. Tag[0]) explicitly.`);
    if (points.length >= MAX_LOGIX_BROWSE_TAGS) warnings.push(`Reached browse limit of ${MAX_LOGIX_BROWSE_TAGS} symbolic tags.`);

    // Bounded initial live read for preview
    const previewCount = Math.min(points.length, MAX_LOGIX_INITIAL_READS);
    for (let i = 0; i < previewCount; i++) {
      signal?.throwIfAborted();
      try {
        points[i].value = await this.readPoint(points[i], signal);
      } catch (error) {
        if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
      }
    }

    return { identity: this.identity, family: 'logix', points, warnings };
  }

  async _browsePccc(signal) {
    const points = [];
    const warnings = [];

    for (const file of PCCC_PROBE_FILES) {
      for (let idx = 0; idx < file.max; idx++) {
        signal?.throwIfAborted();
        if (file.kind === 'timer' || file.kind === 'counter') {
          const base = `${file.prefix}${idx}`;
          const accAddr = `${base}.ACC`;
          try {
            const accVal = await this.readPoint({ addressMode: 'pccc', pcccAddress: accAddr }, signal);
            points.push({
              addressMode: 'pccc',
              pcccAddress: accAddr,
              name: accAddr,
              type: 'int16',
              access: 'read-write',
              readable: true,
              writable: true,
              value: accVal,
            });
          } catch (error) {
            if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
            break;
          }

          for (const sub of [
            { suffix: '.PRE', type: 'int16', access: 'read-write', writable: true },
            { suffix: '.DN', type: 'boolean', access: 'read', writable: false },
          ]) {
            const subAddr = `${base}${sub.suffix}`;
            try {
              const val = await this.readPoint({ addressMode: 'pccc', pcccAddress: subAddr }, signal);
              points.push({
                addressMode: 'pccc',
                pcccAddress: subAddr,
                name: subAddr,
                type: sub.type,
                access: sub.access,
                readable: true,
                writable: sub.writable,
                value: val,
              });
            } catch (error) {
              if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
            }
          }
          continue;
        }

        const pcccAddress = `${file.prefix}${idx}`;
        const parsed = parsePcccAddress(pcccAddress);
        try {
          const val = await this.readPoint({ addressMode: 'pccc', pcccAddress: parsed.address }, signal);
          const writable = file.access === 'read-write' && !parsed.readOnly;
          points.push({
            addressMode: 'pccc',
            pcccAddress: parsed.address,
            name: parsed.address,
            type: parsed.mergeType,
            access: writable ? 'read-write' : 'read',
            readable: true,
            writable,
            value: val,
          });
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
          break;
        }
      }
    }

    if (!points.length) {
      warnings.push('No active PCCC data table files responded in the standard address scan.');
    }
    return { identity: this.identity, family: 'pccc', points, warnings };
  }

  async _browseGenericCip(signal) {
    const points = [];
    const warnings = [];
    const probe = buildParameterObjectProbe();

    // 1. Try Parameter Object (Class 0x0F)
    let maxInstance = 0;
    for (const req of [probe.maxInstanceRequest(), probe.numInstancesRequest()]) {
      try {
        const reply = await this._sendCip(req, signal);
        if (reply.generalStatus === 0x00 && reply.data.length >= 2) {
          maxInstance = reply.data.readUInt16LE(0);
          if (maxInstance > 0) break;
        }
      } catch (error) {
        if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
      }
    }

    if (maxInstance > 0) {
      const limit = Math.min(maxInstance, MAX_CIP_PARAM_INSTANCES);
      if (maxInstance > MAX_CIP_PARAM_INSTANCES) {
        warnings.push(`Parameter Object reports ${maxInstance} instances; scanned first ${MAX_CIP_PARAM_INSTANCES}.`);
      }
      for (let inst = 1; inst <= limit; inst++) {
        signal?.throwIfAborted();
        let dataType;
        try {
          const dtReply = await this._sendCip(probe.dataTypeRequest(inst), signal);
          if (dtReply.generalStatus !== 0x00 || dtReply.data.length < 1) continue;
          dataType = dtReply.data.readUInt8(0);
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
          continue;
        }

        let name = `Parameter ${inst}`;
        let units;
        let readOnly = true;
        let value;

        try {
          const nameReply = await this._sendCip(probe.nameRequest(inst), signal);
          if (nameReply.generalStatus === 0x00 && nameReply.data.length >= 1) {
            const parsedName = probe.parseShortString(nameReply.data).trim();
            if (parsedName) name = parsedName;
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }

        try {
          const descReply = await this._sendCip(probe.descriptorRequest(inst), signal);
          if (descReply.generalStatus === 0x00 && descReply.data.length >= 2) {
            readOnly = probe.parseDescriptor(descReply.data).readOnly;
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }

        try {
          const unitsReply = await this._sendCip(probe.unitsRequest(inst), signal);
          if (unitsReply.generalStatus === 0x00 && unitsReply.data.length >= 1) {
            const parsedUnits = probe.parseShortString(unitsReply.data).trim();
            if (parsedUnits) units = parsedUnits;
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }

        try {
          const valReply = await this._sendCip(probe.valueRequest(inst), signal);
          if (valReply.generalStatus === 0x00) {
            value = decodeCipAtomicValue(dataType, valReply.data, 0);
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }

        const mergeType = cipTypeToMergeType(dataType) ?? 'number';
        points.push({
          addressMode: 'cip',
          cipClass: CIP_CLASS.PARAMETER,
          cipInstance: inst,
          cipAttribute: 1,
          cipDataType: dataType,
          name,
          units,
          type: mergeType,
          access: readOnly ? 'read' : 'read-write',
          readable: true,
          writable: !readOnly,
          value,
        });
      }
    }

    // 2. Fallback: Assembly Object (Class 0x04) + Identity Object (Class 0x01)
    if (!points.length) {
      for (const inst of COMMON_ASSEMBLY_INSTANCES) {
        signal?.throwIfAborted();
        try {
          const asmReply = await this._sendCip(probe.assemblyDataRequest(inst), signal);
          if (asmReply.generalStatus === 0x00 && asmReply.data.length > 0) {
            const decoded = inferCipDecode(asmReply.data, {});
            const mergeType = decoded.cipDataType ? (cipTypeToMergeType(decoded.cipDataType) ?? 'string') : 'string';
            points.push({
              addressMode: 'cip',
              cipClass: CIP_CLASS.ASSEMBLY,
              cipInstance: inst,
              cipAttribute: 3,
              ...(decoded.cipDataType ? { cipDataType: decoded.cipDataType } : {}),
              name: `Assembly ${inst} Data (${asmReply.data.length}B)`,
              type: mergeType,
              access: 'read',
              readable: true,
              writable: false,
              value: decoded.value,
            });
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }
      }

      for (const attr of IDENTITY_ATTRS) {
        signal?.throwIfAborted();
        try {
          const idReply = await this._sendCip(buildGetAttributeSingle(CIP_CLASS.IDENTITY, 1, attr.attr), signal);
          if (idReply.generalStatus === 0x00) {
            const value = decodeCipAtomicValue(attr.cipDataType, idReply.data, 0);
            points.push({
              addressMode: 'cip',
              cipClass: CIP_CLASS.IDENTITY,
              cipInstance: 1,
              cipAttribute: attr.attr,
              cipDataType: attr.cipDataType,
              name: attr.name,
              type: attr.type,
              access: 'read',
              readable: true,
              writable: false,
              value,
            });
          }
        } catch (error) {
          if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
        }
      }
    }

    return { identity: this.identity, family: 'cip', points, warnings };
  }

  async readPointWithType(spec, signal) {
    signal?.throwIfAborted();
    if (!spec || typeof spec !== 'object') {
      throw new EipRequestError('Invalid EtherNet/IP point specification.', 'rejected');
    }

    if (spec.addressMode === 'symbolic') {
      const req = buildReadTagRequest(spec.tagName, 1);
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `CIP Read Tag "${spec.tagName}" failed: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      const parsed = parseReadTagReply(reply.data);
      return { value: parsed.value, cipDataType: parsed.typeCode };
    }

    if (spec.addressMode === 'pccc') {
      const parsed = parsePcccAddress(spec.pcccAddress);
      const req = buildPcccCipRequest(buildPcccTypedRead(parsed, this._nextTns()));
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `PCCC Read "${parsed.address}" CIP error: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      try {
        const res = parsePcccReply(reply.data, parsed);
        return { value: res.value, cipDataType: undefined };
      } catch (pcccErr) {
        throw new EipRequestError(
          `PCCC Read "${parsed.address}" failed: ${pcccErr.message}`,
          'rejected',
          { pcccStatus: pcccErr.pcccStatus, pcccExtStatus: pcccErr.pcccExtStatus },
        );
      }
    }

    if (spec.addressMode === 'cip') {
      const req = buildGetAttributeSingle(spec.cipClass, spec.cipInstance, spec.cipAttribute);
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `CIP Get_Attribute_Single (${spec.cipClass}:${spec.cipInstance}:${spec.cipAttribute}) failed: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      return inferCipDecode(reply.data, spec);
    }

    throw new EipRequestError(`Unsupported EtherNet/IP addressMode "${spec.addressMode}".`, 'rejected');
  }

  async readPoint(spec, signal) {
    const res = await this.readPointWithType(spec, signal);
    return res.value;
  }

  async writePoint(spec, value, signal) {
    signal?.throwIfAborted();
    if (!spec || typeof spec !== 'object') {
      throw new EipRequestError('Invalid EtherNet/IP point specification.', 'rejected');
    }

    if (spec.addressMode === 'symbolic') {
      const typeCode = Number.isInteger(spec.cipDataType)
        ? spec.cipDataType
        : mergeTypeToDefaultCipType(spec.type);
      const req = buildWriteTagRequest(spec.tagName, typeCode, value, 1);
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `CIP Write Tag "${spec.tagName}" failed: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      return;
    }

    if (spec.addressMode === 'pccc') {
      const parsed = parsePcccAddress(spec.pcccAddress);
      if (parsed.readOnly) {
        throw new EipRequestError(`PCCC address "${parsed.address}" is read-only.`, 'rejected');
      }
      const pcccPayload = parsed.bitIndex !== null
        ? buildPcccMaskedBitWrite(parsed, Boolean(value), this._nextTns())
        : buildPcccTypedWrite(parsed, value, this._nextTns());
      const req = buildPcccCipRequest(pcccPayload);
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `PCCC Write "${parsed.address}" CIP error: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      try {
        parsePcccReply(reply.data, null);
      } catch (pcccErr) {
        throw new EipRequestError(
          `PCCC Write "${parsed.address}" failed: ${pcccErr.message}`,
          pcccErr.pcccStatus !== undefined ? 'rejected' : 'unknown',
          { pcccStatus: pcccErr.pcccStatus, pcccExtStatus: pcccErr.pcccExtStatus },
        );
      }
      return;
    }

    if (spec.addressMode === 'cip') {
      const typeCode = Number.isInteger(spec.cipDataType)
        ? spec.cipDataType
        : mergeTypeToDefaultCipType(spec.type);
      const rawBytes = encodeCipAtomicValue(typeCode, value);
      const req = buildSetAttributeSingle(spec.cipClass, spec.cipInstance, spec.cipAttribute, rawBytes);
      const reply = await this._sendCip(req, signal);
      if (reply.generalStatus !== 0x00) {
        throw new EipRequestError(
          `CIP Set_Attribute_Single (${spec.cipClass}:${spec.cipInstance}:${spec.cipAttribute}) failed: ${reply.statusText}`,
          'rejected',
          { generalStatus: reply.generalStatus, extendedStatus: reply.extendedStatus },
        );
      }
      return;
    }

    throw new EipRequestError(`Unsupported EtherNet/IP addressMode "${spec.addressMode}".`, 'rejected');
  }

  async isParameterReadOnly(instanceId, signal) {
    try {
      const reply = await this._sendCip(
        buildGetAttributeSingle(CIP_CLASS.PARAMETER, instanceId, 4),
        signal,
      );
      if (reply.generalStatus === 0x00 && reply.data.length >= 2) {
        return (reply.data.readUInt16LE(0) & 0x0010) !== 0;
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof EipRequestError && error.outcome === 'unknown')) throw error;
    }
    return false;
  }

  close() {
    this.connected = false;
    return this.transport.close();
  }
}
