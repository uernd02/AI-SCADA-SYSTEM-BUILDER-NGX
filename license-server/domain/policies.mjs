// Pure SCADA Licensing Policies: Seat Allocation, Primary/Standby Redundancy,
// Anti-Drift-Walk Origin Anchoring, Per-Seat Monotonic Tag Quota, and Tamper-Evident Audit Hash Chain.
// ZERO I/O, ZERO DB, ZERO HTTP.

import {
  AUDIT_GENESIS_HASH,
  DOMAIN_SEPARATORS,
  LICENSE_CERT_SCHEMA,
  LIMITS,
  TAG_UNLOCK_SCHEMA,
} from './constants.mjs';
import { conflict, forbidden } from './errors.mjs';
import { scoreHardwareMatch } from './hardwareFingerprint.mjs';
import { canonicalizeJson, sha3_256Hex } from './pqcCrypto.mjs';

export function assertLicenseEligible(license, nowIso) {
  if (!license) {
    throw forbidden('LICENSE_NOT_FOUND', 'License key is invalid.');
  }
  if (license.status !== 'active') {
    throw forbidden('LICENSE_NOT_ACTIVE', `License status is "${license.status}".`);
  }
  if (license.expiresAt && Date.parse(nowIso) > Date.parse(license.expiresAt)) {
    throw forbidden('LICENSE_EXPIRED', 'License has expired.', { expiresAt: license.expiresAt });
  }
}

/**
 * Determine seat allocation for an incoming hardware profile against existing active seats.
 * Defends against incremental "Ship of Theseus" drift-walk by anchoring against immutable originHwSignals
 * AND enforcing max automatic drift count + high-weight anchor preservation.
 */
export function resolveSeatAllocation({
  license,
  activeSeats,
  incomingHwProfile,
  requestedSeatRole = null,
}) {
  if (!license.allowVm && incomingHwProfile.isVm) {
    throw forbidden(
      'VM_NOT_ALLOWED',
      'This license policy does not allow activation inside a Virtual Machine.',
      { hypervisor: incomingHwProfile.hypervisor }
    );
  }

  // 1. Exact fingerprint match (idempotent re-activation on identical hardware)
  const exactMatch = activeSeats.find(
    (seat) => seat.hwFingerprintHash === incomingHwProfile.fingerprintHash
  );
  if (exactMatch) {
    return {
      action: 'reactivate_existing',
      existingSeat: exactMatch,
      matchScore: 100,
      hwDriftDetected: false,
    };
  }

  // 2. Weighted fuzzy match against BOTH current AND immutable origin hardware signals
  let bestFuzzy = null;
  for (const seat of activeSeats) {
    const currentMatch = scoreHardwareMatch(seat.hwSignals, incomingHwProfile.signals);
    if (currentMatch.score < LIMITS.HW_FUZZY_MATCH_THRESHOLD) continue;

    // Anti-drift-walk: disallow dropping high-weight anchors (TPM/Motherboard)
    if (currentMatch.droppedAnchors.length > 0) continue;

    const originSignals = seat.originHwSignals || seat.hwSignals;
    const originMatch = scoreHardwareMatch(originSignals, incomingHwProfile.signals);
    if (originMatch.score < LIMITS.HW_ORIGIN_ANCHOR_THRESHOLD) continue;
    if (originMatch.droppedAnchors.length > 0) continue;

    if (!bestFuzzy || currentMatch.score > bestFuzzy.matchScore) {
      bestFuzzy = {
        seat,
        matchScore: currentMatch.score,
        originScore: originMatch.score,
        details: currentMatch,
      };
    }
  }

  if (bestFuzzy) {
    const driftCount = Number(bestFuzzy.seat.driftReactivationCount || 0);
    if (driftCount >= LIMITS.HW_MAX_AUTO_DRIFT_REACTIVATIONS) {
      throw forbidden(
        'HARDWARE_DRIFT_LIMIT_EXCEEDED',
        `Automatic hardware-drift reactivation cap (${LIMITS.HW_MAX_AUTO_DRIFT_REACTIVATIONS}) reached for Seat #${bestFuzzy.seat.seatNumber}. Contact vendor support for RMA re-hosting.`,
        { seatNumber: bestFuzzy.seat.seatNumber, driftCount }
      );
    }
    return {
      action: 'reactivate_fuzzy_match',
      existingSeat: bestFuzzy.seat,
      matchScore: bestFuzzy.matchScore,
      originScore: bestFuzzy.originScore,
      hwDriftDetected: true,
      driftDetails: bestFuzzy.details,
    };
  }

  // 3. New device — check seat capacity
  if (activeSeats.length >= license.maxSeats) {
    throw forbidden(
      'SEAT_LIMIT_EXCEEDED',
      `All ${license.maxSeats} licensed device seat(s) are already activated. Deactivate an existing seat (RMA/Rehost) or upgrade seats.`,
      {
        maxSeats: license.maxSeats,
        activeSeats: activeSeats.length,
      }
    );
  }

  // 4. Pick lowest free seat number in 1..maxSeats
  const usedSeatNumbers = new Set(activeSeats.map((s) => Number(s.seatNumber)));
  let nextSeatNumber = 1;
  while (usedSeatNumbers.has(nextSeatNumber) && nextSeatNumber <= license.maxSeats) {
    nextSeatNumber += 1;
  }
  if (nextSeatNumber > license.maxSeats) {
    throw conflict('SEAT_ALLOCATION_CONFLICT', 'No free seat slot available.');
  }

  // 5. Resolve Primary/Standby/Single/Node role strictly
  const hasPrimary = activeSeats.some((s) => s.seatRole === 'primary');
  let seatRole = requestedSeatRole;

  if (license.redundancyMode === 'single') {
    if (seatRole && seatRole !== 'single') {
      throw forbidden('INVALID_SEAT_ROLE', 'Single-PC license only permits seatRole "single".');
    }
    seatRole = 'single';
  } else if (license.redundancyMode === 'primary_standby') {
    if (!seatRole) {
      seatRole = hasPrimary ? 'standby' : 'primary';
    }
    if (seatRole !== 'primary' && seatRole !== 'standby') {
      throw forbidden('INVALID_SEAT_ROLE', 'Redundant license requires seatRole "primary" or "standby".');
    }
    if (seatRole === 'primary' && hasPrimary) {
      throw conflict(
        'PRIMARY_SEAT_ALREADY_ASSIGNED',
        'A Primary PC is already active for this license. Activate this machine as "standby" or deactivate the existing Primary first.'
      );
    }
  } else {
    if (seatRole && seatRole !== 'node') {
      throw forbidden('INVALID_SEAT_ROLE', 'Multi-node license only permits seatRole "node".');
    }
    seatRole = 'node';
  }

  return {
    action: 'allocate_new_seat',
    seatNumber: nextSeatNumber,
    seatRole,
    matchScore: 100,
    hwDriftDetected: false,
  };
}

/**
 * Build canonical Hybrid-PQC Activation Certificate Payload (.ngxlic).
 * Uses seat-level effectiveTagLimit & effectiveUnlockSeq (never leaks unredeemed or single_seat unlocks!).
 */
export function buildActivationCertificatePayload({
  certId,
  certVersion,
  license,
  activation,
  signingKeyId,
  issuedAt,
  nonce = null,
  localHostAnchor = null,
}) {
  return {
    schema: LICENSE_CERT_SCHEMA,
    certId,
    certVersion,
    signingKeyId,
    licenseId: license.licenseId,
    customerId: license.customerId,
    projectId: license.projectId,
    activationId: activation.activationId,
    seatNumber: activation.seatNumber,
    seatRole: activation.seatRole,
    maxSeats: license.maxSeats,
    redundancyMode: license.redundancyMode,
    licenseType: license.licenseType,
    hwFingerprintHash: activation.hwFingerprintHash,
    ...(localHostAnchor ? { localHostAnchor } : {}),
    hwMatchThreshold: LIMITS.HW_FUZZY_MATCH_THRESHOLD,
    baseTagLimit: license.baseTagLimit,
    effectiveTagLimit: activation.effectiveTagLimit,
    effectiveUnlockSeq: activation.effectiveUnlockSeq,
    allowedFeatures: [...(license.allowedFeatures || [])].sort(),
    allowOfflineForever: Boolean(license.allowOfflineForever),
    allowVm: Boolean(license.allowVm),
    requireHeartbeat: Boolean(license.requireHeartbeat),
    heartbeatGraceDays: license.heartbeatGraceDays,
    issuedAt,
    expiresAt: license.expiresAt || null,
    nonce: nonce || null,
  };
}

export function buildTagUnlockGrantPayload({
  unlockId,
  grantId,
  license,
  unlockSeq,
  previousTagLimit,
  deltaTags,
  newTagLimit,
  scope,
  targetActivationId = null,
  poNumber = '',
  note = '',
  issuedBy,
  issuedAt,
  expiresAt = null,
  signingKeyId,
}) {
  return {
    schema: TAG_UNLOCK_SCHEMA,
    unlockId,
    grantId,
    signingKeyId,
    licenseId: license.licenseId,
    customerId: license.customerId,
    projectId: license.projectId,
    scope,
    targetActivationId: targetActivationId || null,
    unlockSeq,
    previousTagLimit,
    deltaTags,
    newTagLimit,
    poNumber,
    note,
    issuedBy,
    issuedAt,
    expiresAt,
  };
}

export function computeAuditRowHash(prevHash, entry) {
  const safePrev = typeof prevHash === 'string' && prevHash ? prevHash : AUDIT_GENESIS_HASH;
  const canonical = canonicalizeJson({
    prevHash: safePrev,
    eventType: entry.eventType,
    severity: entry.severity || 'info',
    licenseId: entry.licenseId || null,
    activationId: entry.activationId || null,
    unlockId: entry.unlockId || null,
    projectId: entry.projectId || null,
    actor: entry.actor || 'system',
    ipAddress: entry.ipAddress || '',
    ispOrg: entry.ispOrg || '',
    hwFingerprintHash: entry.hwFingerprintHash || '',
    details: entry.details || {},
    createdAt: entry.createdAt,
  });
  return sha3_256Hex(`${DOMAIN_SEPARATORS.AUDIT_CHAIN}${canonical}`);
}

export function verifyAuditHashChain(rows, initialPrevHash = AUDIT_GENESIS_HASH) {
  let expectedPrev = initialPrevHash;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.prevHash !== expectedPrev) {
      return {
        ok: false,
        brokenAtIndex: i,
        logId: row.logId,
        reason: 'prev_hash link mismatch (deleted or reordered row detected).',
      };
    }
    const recomputed = computeAuditRowHash(row.prevHash, {
      eventType: row.eventType,
      severity: row.severity,
      licenseId: row.licenseId,
      activationId: row.activationId,
      unlockId: row.unlockId,
      projectId: row.projectId,
      actor: row.actor,
      ipAddress: row.ipAddress,
      ispOrg: row.ispOrg,
      hwFingerprintHash: row.hwFingerprintHash,
      details: row.details,
      createdAt: row.createdAt,
    });
    if (recomputed !== row.rowHash) {
      return {
        ok: false,
        brokenAtIndex: i,
        logId: row.logId,
        reason: 'row_hash mismatch (modified audit row detected).',
      };
    }
    expectedPrev = row.rowHash;
  }
  return { ok: true, verifiedCount: rows.length, headHash: expectedPrev };
}
