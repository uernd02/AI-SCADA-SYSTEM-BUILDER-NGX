// Pure Domain Logic for Phase 5.2 (Append-Only Committed Tag Registry & Tamper Guard),
// Phase 5.3 (Multi-Device Dynamic Tag Draft Selection), and Phase 5.4 (Standalone Feature Builder).
// STRICTLY PURE: ZERO I/O, ZERO SQLite, ZERO HTTP, ZERO hardcoded tag limits (100% dynamic!).

import { createHash } from 'node:crypto';
import { FORBIDDEN_KEYS } from './constants.mjs';
import { assertNoPrototypePollution, makeDomainError } from './contracts.mjs';

const SAFE_TAG_RE = /^[A-Za-z0-9_.\-/:]+$/;
const NUMERIC_DATA_TYPES = new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number']);
const VALID_ALARM_OPERATORS = new Set(['>', '>=', '<', '<=', '==', '!=']);
const ORDERED_ALARM_OPERATORS = new Set(['>', '>=', '<', '<=']);
const VALID_ALARM_PRIORITIES = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'DIAGNOSTIC']);

export const STANDALONE_FEATURE_TAG_TARGETS = Object.freeze([
  'real-time-overview',
  'historian',
  'alarms',
  'trends',
  'reports',
  'tag-list',
  'scheduler',
  'recipes',
  'ask-ai',
]);

function hasForbiddenTagSegment(tag) {
  return typeof tag === 'string' && tag.split('.').some((seg) => FORBIDDEN_KEYS.has(seg.trim()));
}

function canonicalBindingValue(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(canonicalBindingValue);
  if (typeof v === 'object') {
    const keys = Object.keys(v)
      .filter((k) => !FORBIDDEN_KEYS.has(k) && v[k] !== undefined && v[k] !== null && v[k] !== '')
      .sort();
    if (!keys.length) return null;
    const out = {};
    for (const k of keys) out[k] = canonicalBindingValue(v[k]);
    return out;
  }
  return String(v);
}

function canonicalNumOrStr(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean' || typeof v === 'object') return '__INVALID__';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '__INVALID__';
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : s;
}

/**
 * Compute canonical wire-binding signature string for any protocol tag mapping.
 * Captures deviceId, register/address/area, OPC UA nodeId, MQTT topic, BACnet object,
 * S7 DB/offset, DNP3/EIP/SLMP driverFields, data type, access, scaling, and byte order.
 */
export function canonicalTagBindingSignature(m) {
  const df = m?.driverFields && typeof m.driverFields === 'object' ? m.driverFields : null;
  const normScale = m?.scale === undefined || m?.scale === null ? 1 : canonicalNumOrStr(m.scale);
  const normOffset = m?.offset === undefined || m?.offset === null ? 0 : canonicalNumOrStr(m.offset);
  const normByteOrder = canonicalBindingValue(m?.byteOrder) ?? 'ABCD';
  const normAccess = canonicalBindingValue(m?.access) ?? 'read';
  return JSON.stringify({
    deviceId: canonicalBindingValue(m?.deviceId),
    area: canonicalBindingValue(m?.area),
    address: canonicalNumOrStr(m?.address),
    register: canonicalNumOrStr(m?.register),
    nodeId: canonicalBindingValue(m?.nodeId),
    topic: canonicalBindingValue(m?.topic),
    objectType: canonicalBindingValue(m?.objectType),
    objectInstance: canonicalNumOrStr(m?.objectInstance),
    propertyId: canonicalNumOrStr(m?.propertyId),
    bitIndex: canonicalNumOrStr(m?.bitIndex),
    type: canonicalBindingValue(m?.type),
    dataType: canonicalBindingValue(m?.dataType),
    access: normAccess,
    writeEnabled: Boolean(m?.writeEnabled),
    writeFunctionCode: canonicalNumOrStr(m?.writeFunctionCode),
    writeMin: canonicalNumOrStr(m?.writeMin),
    writeMax: canonicalNumOrStr(m?.writeMax),
    scale: normScale,
    offset: normOffset,
    byteOrder: normByteOrder,
    wordOrder: canonicalBindingValue(m?.wordOrder),
    pathFormat: canonicalBindingValue(m?.pathFormat),
    streamWrite: canonicalBindingValue(m?.streamWrite),
    bacnetWriteMode: canonicalBindingValue(m?.bacnetWriteMode),
    s7Area: canonicalBindingValue(m?.s7Area ?? (m?.dbNumber !== undefined && m?.dbNumber !== null ? 'DB' : null)),
    dbNumber: canonicalNumOrStr(m?.dbNumber),
    byteOffset: canonicalNumOrStr(m?.byteOffset),
    bitOffset: canonicalNumOrStr(m?.bitOffset),
    rack: canonicalNumOrStr(m?.rack),
    slot: canonicalNumOrStr(m?.slot),
    path: canonicalBindingValue(m?.path),
    symbol: canonicalBindingValue(m?.symbol),
    driverFields: canonicalBindingValue(df),
  });
}

/**
 * Cryptographic SHA3-256 binding hash of a tag's hardware wire mapping.
 */
export function computeTagBindingHash(mapping) {
  return createHash('sha3-256')
    .update('NGX-TAG-BINDING-V1\0', 'utf8')
    .update(canonicalTagBindingSignature(mapping), 'utf8')
    .digest('hex');
}

export function normalizeTagNameStrict(rawTag) {
  const tag = typeof rawTag === 'string' ? rawTag.trim() : '';
  if (!tag || tag.length > 160 || !SAFE_TAG_RE.test(tag) || hasForbiddenTagSegment(tag)) {
    throw makeDomainError(
      400,
      'INVALID_TAG_NAME',
      `Tag name "${String(rawTag || '').slice(0, 64)}" is invalid or contains forbidden characters.`
    );
  }
  return tag;
}

/**
 * 5.2 Append-Only Committed Tag Registry Mutation Guard.
 * Enforces:
 *   - ZERO deletion or unselecting/disabling of any committed tag (`403 COMMITTED_TAG_IMMUTABLE`)
 *   - ZERO register-swap / wire-binding mutation on any committed tag (`403 COMMITTED_TAG_REGISTER_SWAP_BLOCKED`)
 *   - ZERO deletion or protocol mutation on devices hosting committed tags (`403 COMMITTED_DEVICE_IMMUTABLE` / `403 DEVICE_PROTOCOL_LOCKED`)
 *   - STRICT dynamic `verifiedTagQuota` ceiling (`403 LICENSE_TAG_LIMIT_EXCEEDED`)
 *   - Returns newly appended mappings (if any) so caller can commit them append-only.
 */
export function validateAppendOnlyCommMutation({
  committedRows = [],
  committedDeviceProtocols = new Map(),
  verifiedTagQuota = null,
  nextConfig,
  allowAppendingNewTags = true,
}) {
  assertNoPrototypePollution(nextConfig, 'commConfig');
  const nextDevices = Array.isArray(nextConfig?.devices) ? nextConfig.devices : [];
  const nextMappings = Array.isArray(nextConfig?.mappings) ? nextConfig.mappings : [];

  const committedByTag = new Map();
  const committedDeviceIds = new Set();
  for (const row of committedRows) {
    if (!row || !row.tagName) continue;
    committedByTag.set(row.tagName, row);
    if (row.deviceId) committedDeviceIds.add(row.deviceId);
  }

  // 1. Protect committed devices from deletion or protocol swapping
  const nextDeviceById = new Map();
  for (const dev of nextDevices) {
    const id = typeof dev?.id === 'string' ? dev.id.trim() : '';
    if (!id) continue;
    nextDeviceById.set(id, dev);
  }

  for (const devId of committedDeviceIds) {
    const nextDev = nextDeviceById.get(devId);
    if (!nextDev) {
      throw makeDomainError(
        403,
        'COMMITTED_DEVICE_IMMUTABLE',
        `Cannot delete device "${devId}" because it hosts permanently committed licensed tags.`
      );
    }
    const expectedProto = committedDeviceProtocols.get(devId);
    const nextProto = typeof nextDev.protocol === 'string' ? nextDev.protocol.trim().toLowerCase() : '';
    if (expectedProto && nextProto !== expectedProto) {
      throw makeDomainError(
        403,
        'DEVICE_PROTOCOL_LOCKED',
        `Cannot change or clear protocol of device "${devId}" (locked to "${expectedProto}") while hosting committed tags.`
      );
    }
  }

  // 2. Validate uniqueness, check committed immutability & register-swap guard, collect new tags
  const seenNextTags = new Set();
  const nextByTag = new Map();
  const appendedMappings = [];

  for (const m of nextMappings) {
    const tag = normalizeTagNameStrict(m?.tag);
    if (seenNextTags.has(tag)) {
      throw makeDomainError(400, 'DUPLICATE_TAG', `Duplicate communication tag mapping "${tag}".`);
    }
    seenNextTags.add(tag);
    nextByTag.set(tag, m);

    const committed = committedByTag.get(tag);
    if (committed) {
      if (m.enabled === false) {
        throw makeDomainError(
          403,
          'COMMITTED_TAG_IMMUTABLE',
          `Cannot disable or unselect permanently committed tag "${tag}".`
        );
      }
      const incomingHash = computeTagBindingHash(m);
      if (incomingHash !== committed.bindingHash) {
        throw makeDomainError(
          403,
          'COMMITTED_TAG_REGISTER_SWAP_BLOCKED',
          `Cannot modify register address, device binding, or wire configuration of committed tag "${tag}" (register-swap blocked).`
        );
      }
    } else {
      if (!allowAppendingNewTags) {
        throw makeDomainError(
          403,
          'COMMIT_WORKFLOW_REQUIRED',
          `New tag "${tag}" must be committed via the Tag Limit Unlock / Multi-Device Draft Commit workflow.`
        );
      }
      if (m.deviceId && !nextDeviceById.has(m.deviceId)) {
        throw makeDomainError(
          400,
          'UNKNOWN_DEVICE',
          `Tag "${tag}" references unknown deviceId "${m.deviceId}".`
        );
      }
      appendedMappings.push({ ...m, tag, enabled: true });
    }
  }

  // 3. Ensure NO committed tag was deleted / omitted
  for (const [tagName] of committedByTag.entries()) {
    if (!nextByTag.has(tagName)) {
      throw makeDomainError(
        403,
        'COMMITTED_TAG_IMMUTABLE',
        `Cannot delete or unselect permanently committed tag "${tagName}" (append-only registry enforced).`
      );
    }
  }

  // 4. Enforce dynamic cryptographically verified tag quota cap
  if (verifiedTagQuota !== null && Number.isInteger(verifiedTagQuota) && verifiedTagQuota >= 0) {
    const totalCount = seenNextTags.size;
    if (totalCount > verifiedTagQuota) {
      const err = makeDomainError(
        403,
        'LICENSE_TAG_LIMIT_EXCEEDED',
        `Total tags (${totalCount}) exceeds cryptographically verified license quota (${verifiedTagQuota}). Apply a signed +N Tag Limit Unlock key to expand capacity.`
      );
      err.details = {
        requestedTotal: totalCount,
        committedCount: committedByTag.size,
        verifiedTagQuota,
        remainingSlots: Math.max(0, verifiedTagQuota - committedByTag.size),
      };
      throw err;
    }
  }

  return {
    ok: true,
    committedCount: committedByTag.size,
    appendedMappings,
    projectedTotal: seenNextTags.size,
  };
}

/**
 * 5.2 SQLite Tamper Audit & Excess-Tag Filter.
 * Audits `rawCommConfig` against verified `ngx_committed_tags` rows + dynamic `verifiedTagQuota`:
 *   - Strips ALL excess or uncommitted SQLite-injected tags so neither PLC polling nor ANY module sees them!
 *   - Restores any tampered register bindings on committed tags from their authenticated committed mapping JSON!
 *   - Flags `tamperDetected: true` with exact diagnostic lists (`excessTags`, `tamperedTags`, `missingCommittedTags`).
 */
export function auditCommConfigAgainstRegistry({
  rawCommConfig,
  committedRows = [],
  authoritativeDeviceProtocols = new Map(),
  registryTampered = false,
  registryTamperReason = null,
  verifiedTagQuota = null,
  projectMetaTagLimit = null,
}) {
  const rawDevices = Array.isArray(rawCommConfig?.devices) ? rawCommConfig.devices : [];
  const rawMappings = Array.isArray(rawCommConfig?.mappings) ? rawCommConfig.mappings : [];

  const committedByTag = new Map();
  // Enforce dynamic verifiedTagQuota even on committed rows (sorted deterministically by seq ASC)
  const sortedCommitted = [...committedRows].sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  const quotaCap =
    verifiedTagQuota !== null && Number.isInteger(verifiedTagQuota) && verifiedTagQuota >= 0
      ? verifiedTagQuota
      : Infinity;

  const excessCommittedTags = [];
  const committedDeviceIds = new Set();
  for (const row of sortedCommitted) {
    if (!row || !row.tagName) continue;
    if (committedByTag.size < quotaCap) {
      committedByTag.set(row.tagName, row);
      if (row.deviceId) committedDeviceIds.add(row.deviceId);
    } else {
      excessCommittedTags.push(row.tagName);
    }
  }

  // Verify device protocols for all devices hosting committed tags (guards against direct SQLite protocol tamper)
  const tamperedDevices = [];
  let devicesChanged = false;
  const auditedDevices = rawDevices.map((dev) => {
    const devId = typeof dev?.id === 'string' ? dev.id.trim() : '';
    if (!devId || !committedDeviceIds.has(devId)) return dev;
    const expectedProto = authoritativeDeviceProtocols.get(devId);
    const actualProto = typeof dev?.protocol === 'string' ? dev.protocol.trim().toLowerCase() : '';
    if (expectedProto && actualProto !== expectedProto) {
      tamperedDevices.push(devId);
      devicesChanged = true;
      return { ...dev, protocol: expectedProto };
    }
    return dev;
  });

  const excessTags = [...excessCommittedTags];
  const tamperedTags = [];
  const missingCommittedTags = [];
  const authorizedMappings = [];
  const seenTags = new Set();

  for (const m of rawMappings) {
    const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (!tag || seenTags.has(tag)) {
      if (tag) excessTags.push(tag);
      continue;
    }
    const committed = committedByTag.get(tag);
    if (!committed) {
      // Uncommitted or over-quota tag injected directly into SQLite!
      excessTags.push(tag);
      continue;
    }
    seenTags.add(tag);

    const actualHash = computeTagBindingHash(m);
    if (actualHash !== committed.bindingHash || m.enabled === false) {
      tamperedTags.push(tag);
      // Restore authoritative committed binding while keeping committed tag polling safely
      if (committed.mapping && typeof committed.mapping === 'object') {
        authorizedMappings.push({ ...committed.mapping, tag, enabled: true });
      } else {
        authorizedMappings.push({ ...m, tag, enabled: true });
      }
    } else {
      authorizedMappings.push(m);
    }
  }

  // Restore any committed tag that was directly deleted from runtime_project_comm in SQLite
  for (const [tag, committed] of committedByTag.entries()) {
    if (!seenTags.has(tag)) {
      missingCommittedTags.push(tag);
      if (committed.mapping && typeof committed.mapping === 'object') {
        authorizedMappings.push({ ...committed.mapping, tag, enabled: true });
      }
      seenTags.add(tag);
    }
  }

  const metaTagLimitTampered =
    verifiedTagQuota !== null &&
    Number.isInteger(verifiedTagQuota) &&
    (
      projectMetaTagLimit === null ||
      projectMetaTagLimit === undefined ||
      !Number.isInteger(Number(projectMetaTagLimit)) ||
      Number(projectMetaTagLimit) > verifiedTagQuota
    );

  const uniqueExcess = [...new Set(excessTags)];
  const uniqueTampered = [...new Set(tamperedTags)];
  const uniqueMissing = [...new Set(missingCommittedTags)];
  const uniqueTamperedDevices = [...new Set(tamperedDevices)];

  const tamperDetected = Boolean(
    registryTampered ||
    uniqueExcess.length > 0 ||
    uniqueTampered.length > 0 ||
    uniqueMissing.length > 0 ||
    uniqueTamperedDevices.length > 0 ||
    metaTagLimitTampered
  );

  const reasons = [];
  if (registryTampered) {
    reasons.push(registryTamperReason || 'Committed tag registry HMAC/anchor integrity check failed.');
  }
  if (uniqueExcess.length > 0) {
    reasons.push(`Blocked ${uniqueExcess.length} unauthorized/excess SQLite tag(s) exceeding verified quota (${verifiedTagQuota}): ${uniqueExcess.slice(0, 8).join(', ')}`);
  }
  if (uniqueTampered.length > 0) {
    reasons.push(`Detected register-swap/tampering on ${uniqueTampered.length} committed tag(s): ${uniqueTampered.slice(0, 8).join(', ')}`);
  }
  if (uniqueMissing.length > 0) {
    reasons.push(`Detected unauthorized deletion of ${uniqueMissing.length} committed tag(s) from SQLite: ${uniqueMissing.slice(0, 8).join(', ')}`);
  }
  if (uniqueTamperedDevices.length > 0) {
    reasons.push(`Detected unauthorized protocol modification on ${uniqueTamperedDevices.length} committed device(s): ${uniqueTamperedDevices.slice(0, 8).join(', ')}`);
  }
  if (metaTagLimitTampered) {
    reasons.push(`SQLite runtime_project_meta.tag_limit (${projectMetaTagLimit}) exceeds cryptographically verified license quota (${verifiedTagQuota}).`);
  }

  const changed =
    devicesChanged ||
    uniqueExcess.length > 0 ||
    uniqueTampered.length > 0 ||
    uniqueMissing.length > 0 ||
    authorizedMappings.length !== rawMappings.length;

  return {
    tamperDetected,
    reasons,
    excessTags: uniqueExcess,
    tamperedTags: uniqueTampered,
    missingCommittedTags: uniqueMissing,
    tamperedDevices: uniqueTamperedDevices,
    metaTagLimitTampered,
    authorizedTagSet: new Set(authorizedMappings.map((m) => m.tag)),
    filteredConfig: changed
      ? { version: 1, devices: auditedDevices, mappings: authorizedMappings }
      : { version: 1, devices: rawDevices, mappings: rawMappings },
    changed,
  };
}

/**
 * 5.3 Multi-Device Dynamic Draft Selection Validator.
 * Supports selecting new tags across ANY number of project devices in a single atomic draft
 * up to the dynamic remaining quota (`verifiedTagQuota - committedCount`).
 */
export function validateMultiDeviceDraftSelection({
  devices = [],
  committedRows = [],
  existingMappings = [],
  verifiedTagQuota,
  draftItems = [],
  requireConfirmation = false,
  confirmPermanentCommit = false,
}) {
  assertNoPrototypePollution(draftItems, 'draftItems');

  if (!Number.isInteger(verifiedTagQuota) || verifiedTagQuota <= 0) {
    throw makeDomainError(403, 'VERIFIED_QUOTA_UNAVAILABLE', 'Cryptographically verified tag quota is not available.');
  }
  if (!Array.isArray(draftItems)) {
    throw makeDomainError(400, 'INVALID_DRAFT_ITEMS', 'selections must be an array of tag selections.');
  }
  if (draftItems.length > 500) {
    throw makeDomainError(400, 'DRAFT_BATCH_TOO_LARGE', 'A single draft selection may contain at most 500 tags.');
  }
  if (requireConfirmation && draftItems.length === 0) {
    throw makeDomainError(400, 'EMPTY_DRAFT_COMMIT', 'Select at least one new tag before committing.');
  }
  if (requireConfirmation && confirmPermanentCommit !== true) {
    throw makeDomainError(
      400,
      'PERMANENT_COMMIT_CONFIRMATION_REQUIRED',
      'Permanent commit confirmation (confirmPermanentCommit: true) is required. Committed tags are append-only and cannot be unselected or swapped.'
    );
  }

  const committedCount = committedRows.length;
  const remainingBeforeDraft = Math.max(0, verifiedTagQuota - committedCount);
  if (draftItems.length > remainingBeforeDraft) {
    const projectedEarly = committedCount + draftItems.length;
    const err = makeDomainError(
      403,
      'LICENSE_TAG_LIMIT_EXCEEDED',
      `Draft selection (${committedCount} committed + ${draftItems.length} draft = ${projectedEarly}) exceeds verified tag quota (${verifiedTagQuota}). Maximum new tags allowed: ${remainingBeforeDraft}.`
    );
    err.details = {
      committedCount,
      draftCount: draftItems.length,
      projectedTotal: projectedEarly,
      verifiedTagQuota,
      remainingBeforeDraft,
      overflow: projectedEarly - verifiedTagQuota,
    };
    throw err;
  }

  const deviceById = new Map();
  for (const d of devices) {
    if (d && typeof d.id === 'string' && d.id.trim()) {
      deviceById.set(d.id.trim(), d);
    }
  }

  const existingTagSet = new Set();
  for (const row of committedRows) {
    if (row?.tagName) existingTagSet.add(row.tagName);
  }
  for (const m of existingMappings) {
    const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (t) existingTagSet.add(t);
  }

  const perDeviceCounts = {};
  const seenDraftTags = new Set();
  const normalizedItems = [];

  for (let i = 0; i < draftItems.length; i += 1) {
    const item = draftItems[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw makeDomainError(400, 'INVALID_DRAFT_ITEM', `Selection at index ${i} must be an object.`);
    }
    const deviceId = typeof item.deviceId === 'string' ? item.deviceId.trim() : '';
    if (!deviceId || !deviceById.has(deviceId)) {
      throw makeDomainError(400, 'UNKNOWN_DEVICE', `Selection at index ${i} references unknown deviceId "${deviceId}".`);
    }
    const pointId = item.pointId !== undefined && item.pointId !== null && String(item.pointId).trim() !== ''
      ? String(item.pointId).trim()
      : null;
    const explicitTagName = typeof item.tagName === 'string' && item.tagName.trim()
      ? normalizeTagNameStrict(item.tagName)
      : (typeof item.tag === 'string' && item.tag.trim() ? normalizeTagNameStrict(item.tag) : null);

    if (!pointId && !item.mapping) {
      throw makeDomainError(
        400,
        'INVALID_DRAFT_ITEM',
        `Selection at index ${i} must provide either a catalog pointId or a valid mapping specification.`
      );
    }

    if (explicitTagName) {
      if (existingTagSet.has(explicitTagName)) {
        throw makeDomainError(
          409,
          'TAG_ALREADY_COMMITTED',
          `Tag "${explicitTagName}" is already committed in this project.`
        );
      }
      if (seenDraftTags.has(explicitTagName)) {
        throw makeDomainError(
          400,
          'DUPLICATE_DRAFT_TAG',
          `Tag "${explicitTagName}" appears more than once in the draft selection.`
        );
      }
      seenDraftTags.add(explicitTagName);
    }

    perDeviceCounts[deviceId] = (perDeviceCounts[deviceId] || 0) + 1;
    normalizedItems.push({
      deviceId,
      pointId,
      tagName: explicitTagName,
      mapping: item.mapping && typeof item.mapping === 'object' ? item.mapping : null,
    });
  }

  const draftCount = normalizedItems.length;
  const projectedTotal = committedCount + draftCount;
  const remainingAfterDraft = verifiedTagQuota - projectedTotal;

  if (projectedTotal > verifiedTagQuota) {
    const err = makeDomainError(
      403,
      'LICENSE_TAG_LIMIT_EXCEEDED',
      `Draft selection (${committedCount} committed + ${draftCount} draft = ${projectedTotal}) exceeds verified tag quota (${verifiedTagQuota}). Maximum new tags allowed: ${remainingBeforeDraft}.`
    );
    err.details = {
      committedCount,
      draftCount,
      projectedTotal,
      verifiedTagQuota,
      remainingBeforeDraft,
      overflow: projectedTotal - verifiedTagQuota,
      perDeviceCounts,
    };
    throw err;
  }

  return {
    ok: true,
    items: normalizedItems,
    committedCount,
    draftCount,
    projectedTotal,
    verifiedTagQuota,
    remainingBeforeDraft,
    remainingAfterDraft,
    capReached: remainingAfterDraft === 0,
    perDeviceCounts,
  };
}

/**
 * 5.4 Standalone Feature Builder Additive Assignment Validator.
 * Enforces:
 *   - Built-in bundled features ONLY (`403 FEATURE_NOT_BUNDLED` / `403 BUILTIN_FEATURE_LOCKED`)
 *   - Existing assignments LOCKED read-only (`403 EXISTING_ASSIGNMENT_LOCKED`)
 *   - Only cryptographically committed tags can be assigned (`403 TAG_NOT_COMMITTED`)
 */
export function validateStandaloneFeatureBuilderApply({
  projectId = '',
  builtInModuleIds = [],
  currentFeatureConfig,
  committedMappings = [],
  lockedAssignments = null,
  incomingPatch = {},
}) {
  assertNoPrototypePollution(incomingPatch, 'standaloneFeatureBuilder');
  if (!incomingPatch || typeof incomingPatch !== 'object' || Array.isArray(incomingPatch)) {
    throw makeDomainError(400, 'INVALID_BODY', 'Feature Builder apply payload must be a JSON object.');
  }

  const pid = String(projectId || '').trim();
  const builtInSet = new Set(builtInModuleIds.map((id) => String(id || '').trim()).filter(Boolean));
  const tagTargetSet = new Set(STANDALONE_FEATURE_TAG_TARGETS);
  const mappingByTag = new Map();
  for (const m of committedMappings) {
    const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (t) mappingByTag.set(t, m);
  }

  // 1. Block toggling modules: cannot add non-built-in modules OR disable built-in modules!
  if (incomingPatch.modules && typeof incomingPatch.modules === 'object') {
    for (const [modId, enabled] of Object.entries(incomingPatch.modules)) {
      if (FORBIDDEN_KEYS.has(modId)) continue;
      const isBuiltIn = builtInSet.has(modId);
      if (enabled === true && !isBuiltIn) {
        throw makeDomainError(
          403,
          'FEATURE_NOT_BUNDLED',
          `Feature module "${modId}" is not built into this standalone runtime package.`
        );
      }
      if (enabled === false && isBuiltIn) {
        throw makeDomainError(
          403,
          'BUILTIN_FEATURE_LOCKED',
          `Built-in feature module "${modId}" cannot be disabled in standalone runtime.`
        );
      }
    }
  }

  const baseConfig = currentFeatureConfig && typeof currentFeatureConfig === 'object'
    ? structuredClone(currentFeatureConfig)
    : { modules: {}, historian: { tags: 'ALL_NUMERIC' }, alarms: { rules: [] }, trends: { defaultTags: [] } };

  // Ensure modules reflect built-in set exactly
  baseConfig.modules = baseConfig.modules && typeof baseConfig.modules === 'object' ? { ...baseConfig.modules } : {};
  for (const modId of builtInSet) {
    baseConfig.modules[modId] = true;
  }

  // 2. Validate additive `featureTags` assignments per built-in tag-target feature
  const existingFeatureTags =
    baseConfig.featureTags && typeof baseConfig.featureTags === 'object'
      ? baseConfig.featureTags
      : {};
  const nextFeatureTags = { ...existingFeatureTags };

  if (incomingPatch.featureTags && typeof incomingPatch.featureTags === 'object') {
    for (const [fid, rawTagList] of Object.entries(incomingPatch.featureTags)) {
      if (FORBIDDEN_KEYS.has(fid)) continue;
      if (!builtInSet.has(fid)) {
        throw makeDomainError(
          403,
          'FEATURE_NOT_BUNDLED',
          `Cannot assign tags to feature "${fid}" because it is not built into this standalone runtime.`
        );
      }
      if (!tagTargetSet.has(fid)) {
        throw makeDomainError(
          400,
          'FEATURE_DOES_NOT_SUPPORT_TAGS',
          `Feature module "${fid}" does not accept per-tag assignments.`
        );
      }
      if (rawTagList === 'ALL') {
        nextFeatureTags[fid] = 'ALL';
        continue;
      }
      if (!Array.isArray(rawTagList)) {
        throw makeDomainError(400, 'INVALID_FEATURE_TAGS', `featureTags["${fid}"] must be an array of tag names or "ALL".`);
      }

      const cleanIncoming = [];
      const incomingSet = new Set();
      for (const rawT of rawTagList) {
        const tag = normalizeTagNameStrict(rawT);
        if (!mappingByTag.has(tag)) {
          throw makeDomainError(
            403,
            'TAG_NOT_COMMITTED',
            `Tag "${tag}" is not a committed licensed tag in this runtime and cannot be assigned to "${fid}".`
          );
        }
        if (!incomingSet.has(tag)) {
          incomingSet.add(tag);
          cleanIncoming.push(tag);
        }
      }

      // Existing assignments MUST remain permanently locked regardless of prior mode (Array, 'ALL', or undefined)!
      const prevSpec = existingFeatureTags[fid];
      const requiredLocked = new Set();
      if (Array.isArray(prevSpec)) {
        for (const prevTag of prevSpec) {
          const cleanPrev = typeof prevTag === 'string' ? prevTag.trim() : '';
          if (cleanPrev && mappingByTag.has(cleanPrev)) requiredLocked.add(cleanPrev);
        }
      } else if (prevSpec === 'ALL') {
        for (const t of mappingByTag.keys()) requiredLocked.add(t);
      }
      if (lockedAssignments && Array.isArray(lockedAssignments[fid])) {
        for (const lt of lockedAssignments[fid]) {
          const cleanLt = typeof lt === 'string' ? lt.trim() : '';
          if (cleanLt && mappingByTag.has(cleanLt)) requiredLocked.add(cleanLt);
        }
      } else if (prevSpec === undefined) {
        // When no lockedAssignments map is supplied and prior featureTags[fid] was implicit ALL, protect all existing committed tags
        for (const t of mappingByTag.keys()) requiredLocked.add(t);
      }

      for (const lockedTag of requiredLocked) {
        if (!incomingSet.has(lockedTag)) {
          throw makeDomainError(
            403,
            'EXISTING_ASSIGNMENT_LOCKED',
            `Existing tag assignment "${lockedTag}" in feature "${fid}" is permanently locked and cannot be removed.`
          );
        }
      }

      // Preserve 'ALL' if prior spec was 'ALL' (never silently downgrade 'ALL' to a static array!)
      nextFeatureTags[fid] = prevSpec === 'ALL' ? 'ALL' : cleanIncoming;
    }
  }

  // 3. Historian additive tag assignment (if historian is built-in)
  const existingHist = baseConfig.historian && typeof baseConfig.historian === 'object'
    ? { ...baseConfig.historian }
    : { intervalMs: 5000, covDeadband: 0, retentionDays: 90, tags: 'ALL_NUMERIC', tagOverrides: {} };

  if (incomingPatch.historian && typeof incomingPatch.historian === 'object') {
    if (!builtInSet.has('historian')) {
      throw makeDomainError(403, 'FEATURE_NOT_BUNDLED', 'Historian is not built into this standalone runtime.');
    }
    const addHistTags = Array.isArray(incomingPatch.historian.addTags)
      ? incomingPatch.historian.addTags
      : (Array.isArray(incomingPatch.historian.tags) ? incomingPatch.historian.tags : null);

    if (addHistTags !== null) {
      const prevTags = Array.isArray(existingHist.tags) ? [...existingHist.tags] : null;
      const incomingSet = new Set();
      let hasNonNumericAdded = false;
      for (const rawT of addHistTags) {
        const tag = normalizeTagNameStrict(rawT);
        const mapping = mappingByTag.get(tag);
        if (!mapping) {
          throw makeDomainError(403, 'TAG_NOT_COMMITTED', `Tag "${tag}" is not committed and cannot be added to Historian.`);
        }
        const dt = String(mapping.type || mapping.dataType || 'number').trim().toLowerCase();
        if (!NUMERIC_DATA_TYPES.has(dt)) {
          hasNonNumericAdded = true;
        }
        incomingSet.add(tag);
      }
      if (prevTags !== null && Array.isArray(incomingPatch.historian.tags)) {
        for (const prevTag of prevTags) {
          if (mappingByTag.has(prevTag) && !incomingSet.has(prevTag)) {
            throw makeDomainError(
              403,
              'EXISTING_ASSIGNMENT_LOCKED',
              `Existing Historian tag "${prevTag}" is locked and cannot be removed.`
            );
          }
        }
        existingHist.tags = [...new Set([...prevTags, ...incomingSet])];
      } else if (prevTags !== null && Array.isArray(incomingPatch.historian.addTags)) {
        existingHist.tags = [...new Set([...prevTags, ...incomingSet])];
      } else if (prevTags === null && Array.isArray(incomingPatch.historian.tags)) {
        // Mode was 'ALL' or 'ALL_NUMERIC' — block dropping locked tags!
        const histLocked = new Set();
        if (existingHist.tags === 'ALL') {
          for (const t of mappingByTag.keys()) histLocked.add(t);
        } else {
          for (const [t, m] of mappingByTag.entries()) {
            const dt = String(m.type || m.dataType || 'number').trim().toLowerCase();
            if (NUMERIC_DATA_TYPES.has(dt)) histLocked.add(t);
          }
        }
        if (lockedAssignments && Array.isArray(lockedAssignments.historian)) {
          for (const lt of lockedAssignments.historian) {
            if (mappingByTag.has(lt)) histLocked.add(lt);
          }
        }
        for (const lt of histLocked) {
          if (!incomingSet.has(lt)) {
            throw makeDomainError(
              403,
              'EXISTING_ASSIGNMENT_LOCKED',
              `Existing Historian tag "${lt}" is locked and cannot be removed.`
            );
          }
        }
        existingHist.tags = existingHist.tags === 'ALL' ? 'ALL' : [...new Set([...histLocked, ...incomingSet])];
      } else if (prevTags === null && Array.isArray(incomingPatch.historian.addTags)) {
        // When existing mode is ALL_NUMERIC and caller explicitly adds a non-numeric (e.g. boolean) tag,
        // promote to 'ALL' so the newly added non-numeric tag is genuinely recorded by Historian!
        if (existingHist.tags === 'ALL_NUMERIC' && hasNonNumericAdded) {
          existingHist.tags = 'ALL';
        }
      }
    }
  }
  baseConfig.historian = existingHist;

  // 4. Trends additive defaultTags (if trends is built-in)
  const existingTrends = baseConfig.trends && typeof baseConfig.trends === 'object'
    ? { ...baseConfig.trends, defaultTags: Array.isArray(baseConfig.trends.defaultTags) ? [...baseConfig.trends.defaultTags] : [] }
    : { defaultRange: '1h', defaultTags: [] };

  if (incomingPatch.trends && typeof incomingPatch.trends === 'object') {
    if (!builtInSet.has('trends')) {
      throw makeDomainError(403, 'FEATURE_NOT_BUNDLED', 'Trends is not built into this standalone runtime.');
    }
    const prevTrendTags = existingTrends.defaultTags;
    if (Array.isArray(incomingPatch.trends.defaultTags)) {
      const incomingSet = new Set();
      for (const rawT of incomingPatch.trends.defaultTags) {
        const tag = normalizeTagNameStrict(rawT);
        if (!mappingByTag.has(tag)) {
          throw makeDomainError(403, 'TAG_NOT_COMMITTED', `Tag "${tag}" is not committed and cannot be added to Trends.`);
        }
        incomingSet.add(tag);
      }
      for (const prevT of prevTrendTags) {
        if (mappingByTag.has(prevT) && !incomingSet.has(prevT)) {
          throw makeDomainError(
            403,
            'EXISTING_ASSIGNMENT_LOCKED',
            `Existing Trends tag "${prevT}" is locked and cannot be removed.`
          );
        }
      }
      existingTrends.defaultTags = [...new Set([...prevTrendTags, ...incomingSet])];
    } else if (Array.isArray(incomingPatch.trends.addTags)) {
      for (const rawT of incomingPatch.trends.addTags) {
        const tag = normalizeTagNameStrict(rawT);
        if (!mappingByTag.has(tag)) {
          throw makeDomainError(403, 'TAG_NOT_COMMITTED', `Tag "${tag}" is not committed and cannot be added to Trends.`);
        }
        if (!existingTrends.defaultTags.includes(tag)) {
          existingTrends.defaultTags.push(tag);
        }
      }
    }
  }
  baseConfig.trends = existingTrends;

  // 5. Alarms additive-only rules (existing alarm rules are locked & immutable!)
  const existingRules = Array.isArray(baseConfig.alarms?.rules) ? [...baseConfig.alarms.rules] : [];
  const cfgPrefix = pid ? `cfg_${pid}_` : '';
  const existingRuleIds = new Set();
  for (const r of existingRules) {
    const rid = String(r?.id || '').trim();
    if (!rid) continue;
    existingRuleIds.add(rid);
    if (cfgPrefix) {
      if (rid.startsWith(cfgPrefix)) {
        existingRuleIds.add(rid.slice(cfgPrefix.length));
      } else {
        existingRuleIds.add(`${cfgPrefix}${rid}`);
      }
    }
  }
  const addedAlarmRules = [];

  if (Array.isArray(incomingPatch.alarmsToAdd) && incomingPatch.alarmsToAdd.length > 0) {
    if (!builtInSet.has('alarms')) {
      throw makeDomainError(403, 'FEATURE_NOT_BUNDLED', 'Alarms (ISA-18.2) is not built into this standalone runtime.');
    }
    if (incomingPatch.alarmsToAdd.length > 100) {
      throw makeDomainError(400, 'TOO_MANY_ALARM_RULES', 'At most 100 alarm rules may be added in a single request.');
    }
    for (let i = 0; i < incomingPatch.alarmsToAdd.length; i += 1) {
      const r = incomingPatch.alarmsToAdd[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        throw makeDomainError(400, 'INVALID_ALARM_RULE', `Alarm rule at index ${i} must be an object.`);
      }
      const tag = normalizeTagNameStrict(r.tag);
      const mapping = mappingByTag.get(tag);
      if (!mapping) {
        throw makeDomainError(403, 'TAG_NOT_COMMITTED', `Alarm rule tag "${tag}" is not a committed licensed tag.`);
      }
      const operator = String(r.operator || '>').trim();
      if (!VALID_ALARM_OPERATORS.has(operator)) {
        throw makeDomainError(400, 'INVALID_ALARM_OPERATOR', `Unsupported alarm operator "${operator}".`);
      }
      const dt = String(mapping.type || mapping.dataType || 'number').trim().toLowerCase();
      let threshold = r.threshold;
      if (threshold === null || threshold === undefined || typeof threshold === 'object') {
        throw makeDomainError(400, 'ALARM_INVALID_THRESHOLD', `Alarm rule for "${tag}" requires a valid scalar threshold.`);
      }
      if (ORDERED_ALARM_OPERATORS.has(operator)) {
        if (!NUMERIC_DATA_TYPES.has(dt)) {
          throw makeDomainError(
            400,
            'ALARM_OPERATOR_TYPE_MISMATCH',
            `Ordered operator "${operator}" cannot be used on non-numeric tag "${tag}" (type=${dt}).`
          );
        }
        const n = Number(threshold);
        if (typeof threshold === 'boolean' || !Number.isFinite(n)) {
          throw makeDomainError(400, 'ALARM_INVALID_THRESHOLD', `Alarm rule for "${tag}" requires a finite numeric threshold.`);
        }
        threshold = n;
      } else if (dt === 'boolean' || dt === 'bool') {
        if (threshold === true || threshold === 1 || String(threshold).trim().toLowerCase() === 'true' || String(threshold).trim() === '1') {
          threshold = true;
        } else if (threshold === false || threshold === 0 || String(threshold).trim().toLowerCase() === 'false' || String(threshold).trim() === '0') {
          threshold = false;
        } else {
          throw makeDomainError(400, 'ALARM_INVALID_THRESHOLD', `Boolean alarm rule for "${tag}" requires threshold true or false.`);
        }
      } else if (NUMERIC_DATA_TYPES.has(dt)) {
        const n = Number(threshold);
        if (typeof threshold === 'boolean' || !Number.isFinite(n)) {
          throw makeDomainError(400, 'ALARM_INVALID_THRESHOLD', `Numeric alarm rule for "${tag}" requires a finite numeric threshold.`);
        }
        threshold = n;
      } else {
        if (typeof threshold !== 'string' || threshold.length > 128) {
          throw makeDomainError(400, 'ALARM_INVALID_THRESHOLD', `String alarm rule for "${tag}" requires a string threshold (<= 128 chars).`);
        }
        threshold = threshold.trim();
      }

      const priority = String(r.priority || r.severity || 'MEDIUM').trim().toUpperCase();
      if (!VALID_ALARM_PRIORITIES.has(priority)) {
        throw makeDomainError(400, 'INVALID_ALARM_PRIORITY', `Unsupported alarm priority "${priority}".`);
      }

      const rawId = typeof r.id === 'string' && r.id.trim()
        ? r.id.trim().slice(0, 64)
        : `st_alm_${Date.now()}_${i + 1}`;
      const canonicalCheckId = cfgPrefix ? (rawId.startsWith(cfgPrefix) ? rawId : `${cfgPrefix}${rawId}`) : rawId;
      const strippedCheckId = cfgPrefix && rawId.startsWith(cfgPrefix) ? rawId.slice(cfgPrefix.length) : rawId;
      if (existingRuleIds.has(rawId) || existingRuleIds.has(canonicalCheckId) || existingRuleIds.has(strippedCheckId)) {
        throw makeDomainError(
          403,
          'EXISTING_ASSIGNMENT_LOCKED',
          `Existing alarm rule "${rawId}" is locked and cannot be overwritten.`
        );
      }
      existingRuleIds.add(rawId);
      existingRuleIds.add(canonicalCheckId);
      existingRuleIds.add(strippedCheckId);

      const cleanRule = {
        id: rawId,
        name: typeof r.name === 'string' && r.name.trim()
          ? r.name.trim().slice(0, 120)
          : `${tag} ${operator} ${threshold}`,
        tag,
        deviceId: mapping.deviceId || null,
        operator,
        threshold,
        deadband: Number.isFinite(Number(r.deadband)) && Number(r.deadband) >= 0 ? Number(r.deadband) : 0,
        delayMs: Number.isFinite(Number(r.delayMs)) && Number(r.delayMs) >= 0 ? Math.floor(Number(r.delayMs)) : 0,
        priority,
        unit: mapping.unit || '',
        message: typeof r.message === 'string' ? r.message.trim().slice(0, 240) : '',
        enabled: r.enabled !== false,
        latching: r.latching === true,
      };
      addedAlarmRules.push(cleanRule);
      existingRules.push(cleanRule);
    }
  }
  baseConfig.alarms = { ...(baseConfig.alarms || {}), rules: existingRules };

  // Also ensure any explicitly assigned newly committed tags for historian/trends are synced into featureTags
  if (Object.keys(nextFeatureTags).length > 0) {
    baseConfig.featureTags = nextFeatureTags;
  }

  return {
    ok: true,
    mergedFeatureConfig: baseConfig,
    addedAlarmRules,
    nextFeatureTags,
  };
}
