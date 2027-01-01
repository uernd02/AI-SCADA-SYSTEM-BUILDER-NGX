// Pure Domain Policies for Phase 4 Runtime License Gate, IEC 62443 Safety-First Grace Behavior
// & Primary/Standby Redundant Pair Certificate Verification.
// ZERO I/O, ZERO network, ZERO Node fs/sqlite.

import { DEFAULTS, ENFORCER_MODES, LICENSE_CERT_SCHEMA } from './constants.mjs';
import { toNonNegativeIntOrNull, toPositiveIntOrNull } from './contracts.mjs';

/**
 * Evaluate whether a cold-booting SCADA runtime is allowed to start drivers, polling, and HMI.
 * Strictly fail-closed BEFORE any industrial PLC I/O has started.
 */
export function evaluateColdBootGate({
  policy,
  vaultStatus,
  runtimeIntegrity = null,
}) {
  // 1. Verify signed runtime bundle integrity FIRST before trusting any policy relaxation flags!
  if (runtimeIntegrity && runtimeIntegrity.checked && !runtimeIntegrity.ok) {
    return {
      allowRuntimeStart: false,
      mode: ENFORCER_MODES.COLD_BOOT_BLOCKED,
      blockingCode: 'RUNTIME_INTEGRITY_FAILED',
      blockingReason:
        runtimeIntegrity.error ||
        `Installed runtime integrity check failed (modified=${runtimeIntegrity.modifiedFiles?.length || 0}, missing=${runtimeIntegrity.missingFiles?.length || 0}, unexpected=${runtimeIntegrity.unexpectedFiles?.length || 0}).`,
    };
  }

  if (!policy || !policy.requireActivation) {
    return {
      allowRuntimeStart: true,
      mode: ENFORCER_MODES.DISABLED,
      blockingCode: null,
      blockingReason: null,
    };
  }

  if (!vaultStatus || typeof vaultStatus !== 'object') {
    return {
      allowRuntimeStart: false,
      mode: ENFORCER_MODES.COLD_BOOT_BLOCKED,
      blockingCode: 'VAULT_UNAVAILABLE',
      blockingReason: 'Native compiled license vault could not be verified.',
    };
  }

  // 2. First-run unactivated state (STRICT: only when vault itself is healthy & state === 'UNACTIVATED')
  if (
    !vaultStatus.activated &&
    vaultStatus.ok !== false &&
    vaultStatus.state === 'UNACTIVATED' &&
    !vaultStatus.rollbackDetected &&
    !vaultStatus.clockTamperDetected
  ) {
    return {
      allowRuntimeStart: false,
      mode: ENFORCER_MODES.UNACTIVATED_GATE,
      blockingCode: 'LICENSE_ACTIVATION_REQUIRED',
      blockingReason: 'First-run license activation is required before SCADA drivers and HMI can start.',
    };
  }

  // 3. Tamper / Rollback / Clock-Tamper / VM-Blocked / Expired / Vault Error on cold boot
  if (
    policy.failClosedOnColdBootTamper &&
    (!vaultStatus.ok || vaultStatus.state !== 'ACTIVE_VERIFIED')
  ) {
    const code = vaultStatus.state || 'LICENSE_VERIFICATION_FAILED';
    const reason =
      vaultStatus.tamperReason ||
      (vaultStatus.expired
        ? 'Installed license certificate has expired. Import a renewed .ngxlic certificate or reactivate.'
        : `License vault state "${code}" blocks cold startup.`);
    return {
      allowRuntimeStart: false,
      mode: ENFORCER_MODES.COLD_BOOT_BLOCKED,
      blockingCode: code,
      blockingReason: reason,
    };
  }

  // 4. Activated & cryptographically verified -> operate 100% offline forever!
  return {
    allowRuntimeStart: true,
    mode: ENFORCER_MODES.ACTIVE_OFFLINE,
    blockingCode: null,
    blockingReason: null,
  };
}

/**
 * Pure Primary/Standby Redundant Pair Certificate Verification & LAN Duplicate-Seat Detector.
 */
export function evaluateRedundantPairCertificate({
  localCert,
  localNodeId,
  localVerifiedTagLimit = null,
  localHighestUnlockSeq = 0,
  peerCert,
  peerNodeId,
  peerSignatureVerified,
  peerSignatureError = null,
  peerVerifiedTagLimit = null,
  peerHighestUnlockSeq = 0,
  nowMs = Date.now(),
}) {
  const alarms = [];
  const cleanPeerNodeId = String(peerNodeId || '').trim();
  const cleanLocalNodeId = String(localNodeId || '').trim();
  const safePeerUnlockSeq = toNonNegativeIntOrNull(peerHighestUnlockSeq) ?? 0;
  const safeLocalUnlockSeq = toNonNegativeIntOrNull(localHighestUnlockSeq) ?? 0;

  const base = {
    peerNodeId: cleanPeerNodeId,
    verified: false,
    status: 'UNVERIFIED',
    duplicateSeatDetected: false,
    tagQuotaSyncLag: false,
    peerSeatNumber: null,
    peerSeatRole: null,
    peerActivationId: null,
    peerLicenseId: null,
    peerEffectiveTagLimit: null,
    peerHighestUnlockSeq: safePeerUnlockSeq,
    alarms,
  };

  if (!peerCert || !peerCert.payload) {
    alarms.push({
      code: 'PEER_CERT_MISSING',
      severity: 'critical',
      message: `Redundancy peer "${cleanPeerNodeId}" did not present a signed license certificate.`,
      remediation: 'Activate the peer node using its assigned Primary or Standby license seat.',
    });
    return { ...base, status: 'PEER_CERT_MISSING', alarms };
  }

  if (!peerSignatureVerified) {
    alarms.push({
      code: 'PEER_CERT_PQC_INVALID',
      severity: 'critical',
      message: `Redundancy peer "${cleanPeerNodeId}" presented an invalid or forged PQC license certificate: ${peerSignatureError || 'signature verification failed'}.`,
      remediation: 'Isolate the untrusted peer node and re-install a genuine PQC-signed .ngxlic certificate.',
    });
    return { ...base, status: 'PEER_CERT_INVALID', alarms };
  }

  const pp = peerCert.payload;
  const lp = localCert?.payload || null;

  const peerSeatNum = toPositiveIntOrNull(pp.seatNumber);
  const localSeatNum = lp ? toPositiveIntOrNull(lp.seatNumber) : null;
  const peerEffectiveLimit = toPositiveIntOrNull(peerVerifiedTagLimit) ?? toPositiveIntOrNull(pp.effectiveTagLimit);

  base.peerSeatNumber = peerSeatNum;
  base.peerSeatRole = typeof pp.seatRole === 'string' ? pp.seatRole : null;
  base.peerActivationId = typeof pp.activationId === 'string' ? pp.activationId : null;
  base.peerLicenseId = typeof pp.licenseId === 'string' ? pp.licenseId : null;
  base.peerEffectiveTagLimit = peerEffectiveLimit;

  if (pp.schema !== LICENSE_CERT_SCHEMA) {
    alarms.push({
      code: 'PEER_CERT_SCHEMA_INVALID',
      severity: 'critical',
      message: `Peer "${cleanPeerNodeId}" certificate schema "${pp.schema || ''}" is unsupported.`,
      remediation: 'Update peer node runtime and reactivate.',
    });
    return { ...base, status: 'PEER_CERT_INVALID', alarms };
  }

  if (!lp) {
    alarms.push({
      code: 'LOCAL_CERT_UNAVAILABLE',
      severity: 'warn',
      message: 'Local node certificate is not yet cached for redundant pair comparison.',
      remediation: 'Complete local activation or restart license enforcer.',
    });
    return { ...base, status: 'LOCAL_UNACTIVATED', alarms };
  }

  // 0. Cloned nodeId conflict check (never allow same nodeId to skip duplicate-seat checks!)
  if (cleanPeerNodeId && cleanLocalNodeId && cleanPeerNodeId === cleanLocalNodeId) {
    alarms.push({
      code: 'LICENSE_DUPLICATE_NODE_ID_CONFLICT',
      severity: 'critical',
      message: `Remote peer is announcing identical nodeId "${cleanPeerNodeId}" as this node (possible cloned VM/disk). PLC I/O remains protected under IEC 62443 safety-first grace mode.`,
      remediation: 'Assign unique REDUNDANCY_NODE_ID values and activate each node on its own seat.',
    });
    return {
      ...base,
      verified: false,
      status: 'DUPLICATE_SEAT_DETECTED',
      duplicateSeatDetected: true,
      alarms,
    };
  }

  // 1. Project binding match
  if (pp.projectId !== lp.projectId) {
    alarms.push({
      code: 'PEER_PROJECT_MISMATCH',
      severity: 'critical',
      message: `Peer "${cleanPeerNodeId}" is licensed for project "${pp.projectId}", not "${lp.projectId}".`,
      remediation: 'Verify cluster peer URLs and ensure both nodes belong to the same SCADA project.',
    });
    return { ...base, status: 'PROJECT_MISMATCH', alarms };
  }

  // 2. Same License Contract check
  if (pp.licenseId !== lp.licenseId) {
    alarms.push({
      code: 'PEER_LICENSE_MISMATCH',
      severity: 'critical',
      message: `Peer "${cleanPeerNodeId}" uses a different license contract (${pp.licenseId}) than this node (${lp.licenseId}).`,
      remediation: 'Activate both Primary and Standby seats under the same Primary+Standby install license key.',
    });
    return { ...base, status: 'LICENSE_MISMATCH', alarms };
  }

  // 3. Peer certificate expiration check
  if (pp.expiresAt) {
    const expMs = Date.parse(pp.expiresAt);
    if (Number.isFinite(expMs) && nowMs > expMs) {
      alarms.push({
        code: 'PEER_CERT_EXPIRED',
        severity: 'warn',
        message: `Peer "${cleanPeerNodeId}" license certificate expired at ${pp.expiresAt}.`,
        remediation: 'Renew and import an updated .ngxlic certificate on the peer node.',
      });
    }
  }

  // 4. LAN Duplicate-Seat / Cloned-Disk Detection (CRITICAL!)
  const sameActivationId = Boolean(pp.activationId && lp.activationId && pp.activationId === lp.activationId);
  const sameSeatNumber = peerSeatNum !== null && localSeatNum !== null && peerSeatNum === localSeatNum;
  const sameHwFingerprint = Boolean(
    pp.hwFingerprintHash && lp.hwFingerprintHash && pp.hwFingerprintHash === lp.hwFingerprintHash
  );
  const sameLocalAnchor = Boolean(
    pp.localHostAnchor && lp.localHostAnchor && pp.localHostAnchor === lp.localHostAnchor
  );

  if (sameActivationId || sameSeatNumber || sameHwFingerprint || sameLocalAnchor) {
    const reasons = [];
    if (sameActivationId) reasons.push(`identical activationId (${pp.activationId})`);
    if (sameSeatNumber) reasons.push(`identical seat #${peerSeatNum}`);
    if (sameHwFingerprint || sameLocalAnchor) reasons.push('identical hardware fingerprint');
    alarms.push({
      code: 'LICENSE_DUPLICATE_SEAT_DETECTED',
      severity: 'critical',
      message: `LAN duplicate license seat detected with peer "${cleanPeerNodeId}": ${reasons.join(', ')}. PLC I/O remains protected under IEC 62443 safety-first grace mode.`,
      remediation: 'Ensure Primary (Seat 1) and Standby (Seat 2) are each activated individually on their own hardware — never clone license-vault.sqlite across machines.',
    });
    return {
      ...base,
      verified: false,
      status: 'DUPLICATE_SEAT_DETECTED',
      duplicateSeatDetected: true,
      alarms,
    };
  }

  // 5. Primary/Standby Role Complementarity check
  if (lp.redundancyMode === 'primary_standby') {
    if (
      (lp.seatRole === 'primary' && pp.seatRole === 'primary') ||
      (lp.seatRole === 'standby' && pp.seatRole === 'standby')
    ) {
      alarms.push({
        code: 'LICENSE_DUPLICATE_ROLE_CONFLICT',
        severity: 'critical',
        message: `Both local node "${cleanLocalNodeId}" and peer "${cleanPeerNodeId}" hold "${lp.seatRole}" license seats in primary_standby mode.`,
        remediation: 'Deactivate one seat via Mother System RMA and reactivate it as the complementary Primary or Standby role.',
      });
      return {
        ...base,
        verified: false,
        status: 'DUPLICATE_ROLE_CONFLICT',
        duplicateSeatDetected: true,
        alarms,
      };
    }
  }

  // 6. Tag Quota Parity Advisory (Prepares seamlessly for Phase 5 Standby Unlock Sync!)
  const localLimit = toPositiveIntOrNull(localVerifiedTagLimit) ?? toPositiveIntOrNull(lp.effectiveTagLimit) ?? 0;
  const peerLimit = peerEffectiveLimit ?? 0;
  const tagQuotaSyncLag =
    (localLimit > 0 && peerLimit > 0 && localLimit !== peerLimit) ||
    safeLocalUnlockSeq !== safePeerUnlockSeq;

  if (tagQuotaSyncLag) {
    alarms.push({
      code: 'LICENSE_TAG_QUOTA_SYNC_LAG',
      severity: 'warn',
      message: `Redundant pair tag quota differs (local=${localLimit} seq=${safeLocalUnlockSeq}, peer "${cleanPeerNodeId}"=${peerLimit} seq=${safePeerUnlockSeq}).`,
      remediation: 'Apply the same signed +N Tag Limit Unlock key to both Primary and Standby nodes to maintain HA parity.',
    });
  }

  return {
    ...base,
    verified: true,
    status: alarms.length === 0 ? 'PAIR_VERIFIED' : 'PAIR_VERIFIED_WITH_WARNINGS',
    duplicateSeatDetected: false,
    tagQuotaSyncLag,
    alarms,
  };
}

/**
 * IEC 62443 Safety-First Runtime Anomaly Evaluator.
 * SAFETY INVARIANT: NEVER returns `killPlcIo: true` once SCADA runtime is polling live PLCs.
 */
export function evaluateRunningState({
  vaultStatus,
  runtimeIntegrity = null,
  peerEvaluations = [],
  previousGraceStartedAtMs = null,
  graceWindowMs = DEFAULTS.GRACE_WINDOW_MS,
  nowMs = Date.now(),
}) {
  const alarms = [];

  if (vaultStatus) {
    let addedCriticalVaultAlarm = false;
    if (vaultStatus.rollbackDetected) {
      addedCriticalVaultAlarm = true;
      alarms.push({
        code: 'LICENSE_VAULT_ROLLBACK_DETECTED',
        severity: 'critical',
        message: vaultStatus.tamperReason || 'License vault rollback or tampering detected during runtime.',
        remediation: 'Do not restore stale vault backups. Contact vendor support for signed recovery.',
      });
    }
    if (vaultStatus.clockTamperDetected) {
      addedCriticalVaultAlarm = true;
      alarms.push({
        code: 'LICENSE_CLOCK_TAMPER_DETECTED',
        severity: 'critical',
        message: vaultStatus.tamperReason || 'System UTC clock rolled back behind verified monotonic watermark.',
        remediation: 'Restore accurate plant NTP / RTC system time immediately.',
      });
    }
    if (vaultStatus.state === 'VM_NOT_ALLOWED') {
      addedCriticalVaultAlarm = true;
      alarms.push({
        code: 'LICENSE_VM_POLICY_VIOLATION',
        severity: 'critical',
        message: vaultStatus.tamperReason || 'License prohibits Virtual Machine execution.',
        remediation: 'Run on licensed bare-metal hardware or obtain a VM-enabled license.',
      });
    }
    if (vaultStatus.expired) {
      addedCriticalVaultAlarm = true;
      alarms.push({
        code: 'LICENSE_CERTIFICATE_EXPIRED',
        severity: 'critical',
        message: 'License certificate has expired while runtime is active. PLC I/O remains protected during safety grace period.',
        remediation: 'Import a renewed PQC-signed .ngxlic certificate before the next cold restart.',
      });
    }
    // Fail-closed catch-all for generic vault errors (e.g. VAULT_ERROR / unreadable DB) while running (CA-H3)
    if (!addedCriticalVaultAlarm && (!vaultStatus.ok || vaultStatus.state !== 'ACTIVE_VERIFIED')) {
      alarms.push({
        code: 'LICENSE_VAULT_CHECK_ERROR',
        severity: 'critical',
        message: vaultStatus.tamperReason || `License vault integrity state degraded (${vaultStatus.state || 'VAULT_ERROR'}).`,
        remediation: 'Inspect data/license-vault.sqlite integrity and native enforcer diagnostics.',
      });
    }
  } else {
    alarms.push({
      code: 'LICENSE_VAULT_CHECK_ERROR',
      severity: 'critical',
      message: 'Periodic offline license vault integrity check failed.',
      remediation: 'Inspect data/license-vault.sqlite permissions and native enforcer logs.',
    });
  }

  if (runtimeIntegrity && runtimeIntegrity.checked && !runtimeIntegrity.ok) {
    alarms.push({
      code: 'LICENSE_RUNTIME_INTEGRITY_DEGRADED',
      severity: 'critical',
      message:
        runtimeIntegrity.error ||
        `Runtime file tampering detected while running (modified=${runtimeIntegrity.modifiedFiles?.length || 0}, unexpected=${runtimeIntegrity.unexpectedFiles?.length || 0}).`,
      remediation: 'Audit installed runtime directory and reinstall verified signed package during scheduled maintenance.',
    });
  }

  let duplicateSeatDetected = false;
  for (const peerEval of peerEvaluations) {
    if (!peerEval) continue;
    if (peerEval.duplicateSeatDetected) {
      duplicateSeatDetected = true;
    }
    if (Array.isArray(peerEval.alarms)) {
      for (const a of peerEval.alarms) {
        alarms.push(a);
      }
    }
  }

  const hasCriticalAlarm = alarms.some((a) => a.severity === 'critical');
  const hasAnyAlarm = alarms.length > 0;

  if (!hasCriticalAlarm) {
    return {
      mode: ENFORCER_MODES.ACTIVE_OFFLINE,
      killPlcIo: false,
      keepDriversRunning: true,
      allowConfigMutations: true,
      allowTagExpansion: true,
      graceActive: false,
      graceStartedAtMs: null,
      graceRemainingMs: graceWindowMs,
      graceExpired: false,
      duplicateSeatDetected,
      alarms,
      hasWarnings: hasAnyAlarm,
    };
  }

  const graceStartedAtMs = Number.isFinite(previousGraceStartedAtMs) && previousGraceStartedAtMs > 0
    ? previousGraceStartedAtMs
    : nowMs;
  const elapsedMs = Math.max(0, nowMs - graceStartedAtMs);
  const graceRemainingMs = Math.max(0, graceWindowMs - elapsedMs);
  const graceExpired = graceRemainingMs === 0;

  return {
    mode: ENFORCER_MODES.SAFETY_GRACE_ALARM,
    killPlcIo: false,
    keepDriversRunning: true,
    allowConfigMutations: false,
    allowTagExpansion: false,
    graceActive: true,
    graceStartedAtMs,
    graceRemainingMs,
    graceExpired,
    duplicateSeatDetected,
    alarms,
    hasWarnings: true,
  };
}
