// Pure Application Service for Runnable Project Activation Gate, Fixed-Offline Enforcer
// & Primary/Standby Redundant Pair Sync (Phase 4 — Hardened).
// STRICT CLEAN LAYER: Depends ONLY on ../domain/*, ../ports/contracts.mjs, and `node:crypto`.
// ZERO direct `node:fs`, `node:http`, `node:sqlite`, or sibling module imports!

import { randomBytes, timingSafeEqual } from 'node:crypto';

import {
  DEFAULTS,
  DOMAIN_SEPARATORS,
  ENFORCER_MODES,
  REDUNDANT_PEER_SYNC_SCHEMA,
} from '../domain/constants.mjs';
import {
  buildAirGapRequestPayload,
  buildSafeHardwareSummary,
  computeLocalHostAnchor,
  makeDomainError,
  validateAirGapImportInput,
  validateAirGapRequestInput,
  validateOnlineActivationInput,
  validatePeerSyncPayload,
  validateRuntimeLicensePolicy,
  validateTagLimitUnlockInput,
} from '../domain/contracts.mjs';
import {
  evaluateColdBootGate,
  evaluateRedundantPairCertificate,
  evaluateRunningState,
} from '../domain/policies.mjs';
import {
  assertCertificateCachePort,
  assertLicenseAuthorityGatewayPort,
  assertNativeEnforcerPort,
  assertPeerLicenseSyncPort,
  assertRuntimeAlarmSinkPort,
} from '../ports/contracts.mjs';

const MAX_PEER_EVAL_ENTRIES = 64;

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  const ba = Buffer.from(a.toLowerCase(), 'utf8');
  const bb = Buffer.from(b.toLowerCase(), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function createRuntimeLicenseService({
  policy: rawPolicy,
  vaultPath,
  installDir = null,
  enforcer,
  certCache,
  authorityGateway,
  peerSync,
  alarmSink = { emitLicenseEvent: () => {} },
  getRedundancyClusterContext = () => null,
  onActivated = null,
  onTagQuotaUpgraded = null,
  useRegistryAnchor = true,
  clock = { nowMs: () => Date.now(), nowIso: () => new Date().toISOString() },
  healthCheckIntervalMs = DEFAULTS.HEALTH_CHECK_INTERVAL_MS,
  peerSyncIntervalMs = DEFAULTS.PEER_SYNC_INTERVAL_MS,
}) {
  assertNativeEnforcerPort(enforcer);
  assertCertificateCachePort(certCache);
  assertLicenseAuthorityGatewayPort(authorityGateway);
  assertPeerLicenseSyncPort(peerSync);
  assertRuntimeAlarmSinkPort(alarmSink);

  if (!vaultPath || typeof vaultPath !== 'string') {
    throw new Error('createRuntimeLicenseService requires vaultPath.');
  }

  const parsedPolicy = validateRuntimeLicensePolicy(rawPolicy);
  const enforcerInfo = (() => {
    try {
      return enforcer.getInfo() || {};
    } catch {
      return {};
    }
  })();
  const isPinnedNativeBuild = Boolean(enforcerInfo?.pinnedProductionBuild);
  const embeddedTlsPinsPresent = Array.isArray(enforcerInfo?.embeddedTlsSpkiPins) && enforcerInfo.embeddedTlsSpkiPins.length > 0;
  const manifestPresentAtConstruct = Boolean(
    installDir && typeof enforcer.hasIntegrityManifest === 'function' && enforcer.hasIntegrityManifest(installDir)
  );

  // SECURITY (C-2 / CA-C1): When compiled as a pinned production build OR signed bundle manifest/buildId exists,
  // disallow on-disk policy tampering from disabling activation, integrity verification, or cold-boot fail-closed!
  const integrityMandated = Boolean(
    isPinnedNativeBuild || manifestPresentAtConstruct || parsedPolicy.buildId || parsedPolicy.verifyBundleIntegrityOnBoot
  );
  const policy = Object.freeze({
    ...parsedPolicy,
    requireActivation: (isPinnedNativeBuild || manifestPresentAtConstruct) ? true : parsedPolicy.requireActivation,
    verifyBundleIntegrityOnBoot: integrityMandated,
    failClosedOnColdBootTamper: (isPinnedNativeBuild || manifestPresentAtConstruct) ? true : parsedPolicy.failClosedOnColdBootTamper,
  });

  // Runtime state
  let mode = policy.requireActivation ? ENFORCER_MODES.UNACTIVATED_GATE : ENFORCER_MODES.DISABLED;
  let allowRuntimeStart = !policy.requireActivation;
  let runtimeStarted = false;
  let blockingCode = null;
  let blockingReason = null;

  let lastVaultStatus = null;
  let lastRuntimeIntegrity = { checked: false, ok: true };
  let activeCertificate = null;
  let cachedHwSummary = null;

  let graceState = {
    active: false,
    startedAtMs: null,
    remainingMs: policy.graceWindowMs,
    expired: false,
    allowConfigMutations: true,
    allowTagExpansion: true,
    killPlcIo: false,
    keepDriversRunning: true,
    alarms: [],
  };

  /** @type {Map<string, Record<string, any>>} */
  const peerEvaluations = new Map();
  let lastPeerSyncAtMs = null;
  let lastHealthCheckAtMs = null;
  let lastEmittedAlarmSignature = '';

  let activationInFlight = false;
  let tagUnlockInFlight = false;
  let peerSyncInFlight = false;
  let peerSyncInFlightPromise = null;
  let healthTimer = null;
  let peerSyncTimer = null;
  let closed = false;

  function emitAlarmSafe(event) {
    try {
      alarmSink.emitLicenseEvent({
        projectId: policy.projectId,
        category: 'LICENSE',
        source: 'runtime-license-enforcer',
        tsMs: clock.nowMs(),
        ...event,
      });
    } catch {
      // Never allow alarm sink errors to interrupt SCADA runtime
    }
  }

  function refreshHardwareSummarySafe() {
    try {
      const rawHw = enforcer.collectNativeHardware();
      cachedHwSummary = buildSafeHardwareSummary(rawHw);
      return rawHw;
    } catch {
      cachedHwSummary = buildSafeHardwareSummary(null);
      return null;
    }
  }

  function prunePeerEvaluations() {
    const clusterCtx = getRedundancyClusterContext();
    if (!clusterCtx || !clusterCtx.enabled || !Array.isArray(clusterCtx.peers) || clusterCtx.peers.length === 0) {
      peerEvaluations.clear();
      return;
    }
    const allowedIds = new Set(clusterCtx.peers.map((p) => String(p?.id || '').trim()).filter(Boolean));
    for (const key of peerEvaluations.keys()) {
      if (!allowedIds.has(key)) {
        peerEvaluations.delete(key);
      }
    }
    while (peerEvaluations.size > MAX_PEER_EVAL_ENTRIES) {
      const first = peerEvaluations.keys().next().value;
      peerEvaluations.delete(first);
    }
  }

  /**
   * SECURITY (C-2 / CA-C1): Fail-closed runtime bundle integrity verification.
   * When `verifyBundleIntegrityOnBoot` is active, deleting `.ngx-runtime-integrity.json` MUST FAIL CLOSED!
   * Also cross-checks manifest `projectId` and `buildId` against `policy`.
   */
  function checkInstalledRuntimeIntegritySafe() {
    if (!policy.verifyBundleIntegrityOnBoot || !installDir) {
      return { checked: false, ok: true };
    }
    if (typeof enforcer.hasIntegrityManifest === 'function' && !enforcer.hasIntegrityManifest(installDir)) {
      return {
        checked: true,
        ok: false,
        modifiedFiles: [],
        missingFiles: ['.ngx-runtime-integrity.json'],
        unexpectedFiles: [],
        error: 'INTEGRITY_MANIFEST_MISSING: Signed .ngx-runtime-integrity.json was deleted or missing.',
      };
    }
    try {
      const res = enforcer.verifyInstalledRuntime(installDir, policy.vendorPublicKey);
      let ok = Boolean(res?.ok);
      let errMsg = res?.error || null;
      if (ok && res?.projectId && res.projectId !== policy.projectId) {
        ok = false;
        errMsg = `INTEGRITY_PROJECT_MISMATCH: Signed manifest projectId "${res.projectId}" does not match "${policy.projectId}".`;
      }
      if (ok && policy.buildId && res?.buildId && res.buildId !== policy.buildId) {
        ok = false;
        errMsg = `INTEGRITY_BUILD_MISMATCH: Signed manifest buildId "${res.buildId}" does not match "${policy.buildId}".`;
      }
      return {
        checked: true,
        ok,
        modifiedFiles: Array.isArray(res?.modifiedFiles) ? res.modifiedFiles : [],
        missingFiles: Array.isArray(res?.missingFiles) ? res.missingFiles : [],
        unexpectedFiles: Array.isArray(res?.unexpectedFiles) ? res.unexpectedFiles : [],
        error: errMsg,
      };
    } catch (err) {
      return {
        checked: true,
        ok: false,
        modifiedFiles: [],
        missingFiles: [],
        unexpectedFiles: [],
        error: String(err?.message || err || 'Installed runtime integrity verification failed.').slice(0, 300),
      };
    }
  }

  function loadAndVerifyCachedCertificate(vaultStatus) {
    if (!vaultStatus?.activated) {
      activeCertificate = null;
      return null;
    }
    const cached = certCache.loadSealedCertificate();
    if (!cached || !cached.payload || !cached.signatures) {
      activeCertificate = null;
      return null;
    }
    try {
      const verify = enforcer.verifyHybridPayload(
        DOMAIN_SEPARATORS.LICENSE_CERT,
        cached.payload,
        cached.signatures,
        policy.vendorPublicKey
      );
      if (
        verify?.ok &&
        cached.payload.projectId === policy.projectId &&
        cached.payload.certId === vaultStatus.certId &&
        cached.payload.activationId === vaultStatus.activationId
      ) {
        activeCertificate = cached;
        return activeCertificate;
      }
    } catch {
      // Fall through to clear stale in-memory reference (CA-M6)
    }
    activeCertificate = null;
    return null;
  }

  function readVaultStatusSafe({ advanceWatermark = true, nowMs = undefined } = {}) {
    try {
      const opts = {
        vaultPath,
        projectId: policy.projectId,
        advanceWatermark: Boolean(advanceWatermark),
        useRegistryAnchor: Boolean(useRegistryAnchor),
      };
      if (nowMs !== undefined && nowMs !== null) {
        opts.nowMs = nowMs;
      }
      const st = enforcer.vaultStatus(opts);
      lastVaultStatus = st;
      return { ok: true, status: st };
    } catch (err) {
      const msg = String(err?.message || err || 'Native vault check failed.').slice(0, 400);
      const isReset = /VAULT_RESET_DETECTED|VAULT_PROJECT_ANCHOR_CORRUPTED|LOCAL_HOST_HW_MISMATCH|CLOCK_TAMPER_DETECTED/i.test(msg);
      const synthetic = {
        ok: false,
        state: /CLOCK_TAMPER_DETECTED/i.test(msg)
          ? 'CLOCK_TAMPER_DETECTED'
          : (isReset ? 'TAMPERED_ROLLBACK' : 'VAULT_ERROR'),
        projectId: policy.projectId,
        activated: Boolean(lastVaultStatus?.activated),
        verifiedTagLimit: Number(lastVaultStatus?.verifiedTagLimit || 0),
        highestUnlockSeq: Number(lastVaultStatus?.highestUnlockSeq || 0),
        rollbackDetected: isReset && !/CLOCK_TAMPER_DETECTED/i.test(msg),
        clockTamperDetected: /CLOCK_TAMPER_DETECTED/i.test(msg),
        expired: false,
        tamperReason: msg,
      };
      lastVaultStatus = synthetic;
      return { ok: false, status: synthetic, error: msg };
    }
  }

  function syncRunningStateAndAlarms({ nowMs = clock.nowMs() } = {}) {
    if (!runtimeStarted) return;
    prunePeerEvaluations();

    const evalRes = evaluateRunningState({
      vaultStatus: lastVaultStatus,
      runtimeIntegrity: lastRuntimeIntegrity,
      peerEvaluations: [...peerEvaluations.values()],
      previousGraceStartedAtMs: graceState.startedAtMs,
      graceWindowMs: policy.graceWindowMs,
      nowMs,
    });

    const prevMode = mode;
    mode = evalRes.mode;
    graceState = {
      active: evalRes.graceActive,
      startedAtMs: evalRes.graceStartedAtMs,
      remainingMs: evalRes.graceRemainingMs,
      expired: evalRes.graceExpired,
      allowConfigMutations: evalRes.allowConfigMutations,
      allowTagExpansion: evalRes.allowTagExpansion,
      killPlcIo: false, // IEC 62443 hard invariant
      keepDriversRunning: true,
      alarms: evalRes.alarms,
    };

    const sig = evalRes.alarms.map((a) => `${a.severity}:${a.code}`).sort().join('|');
    if (sig !== lastEmittedAlarmSignature) {
      lastEmittedAlarmSignature = sig;
      if (evalRes.graceActive) {
        emitAlarmSafe({
          severity: 'critical',
          action: evalRes.duplicateSeatDetected
            ? 'LICENSE_DUPLICATE_SEAT_DETECTED'
            : 'LICENSE_SAFETY_GRACE_ENTERED',
          detail: evalRes.alarms.map((a) => `[${a.code}] ${a.message}`).join(' ; ').slice(0, 600),
          metadata: {
            mode,
            graceRemainingMs: evalRes.graceRemainingMs,
            keepDriversRunning: true,
            alarms: evalRes.alarms,
          },
        });
      } else if (prevMode === ENFORCER_MODES.SAFETY_GRACE_ALARM && mode === ENFORCER_MODES.ACTIVE_OFFLINE) {
        emitAlarmSafe({
          severity: 'info',
          action: 'LICENSE_SAFETY_GRACE_RECOVERED',
          detail: 'All runtime license integrity & redundant pair checks recovered to ACTIVE_OFFLINE.',
          metadata: { mode },
        });
      }
    }
  }

  function startBackgroundTimers() {
    if (closed || !policy.requireActivation) return;
    if (!healthTimer && healthCheckIntervalMs > 0) {
      healthTimer = setInterval(() => {
        if (!closed && runtimeStarted) {
          void runOfflineHealthCheck();
        }
      }, healthCheckIntervalMs);
      healthTimer.unref?.();
    }
    if (!peerSyncTimer && peerSyncIntervalMs > 0) {
      peerSyncTimer = setInterval(() => {
        if (!closed && runtimeStarted) {
          void runPeerSyncCycle();
        }
      }, peerSyncIntervalMs);
      peerSyncTimer.unref?.();
    }
  }

  function stopBackgroundTimers() {
    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    if (peerSyncTimer) {
      clearInterval(peerSyncTimer);
      peerSyncTimer = null;
    }
  }

  /**
   * Cold-boot evaluation BEFORE SCADA drivers / TagBus / HMI start.
   * Zero internet calls ever!
   */
  async function initializeColdBoot({ nowMs = undefined } = {}) {
    refreshHardwareSummarySafe();

    // SECURITY (C-2 / CA-C1): ALWAYS verify bundle integrity BEFORE honoring requireActivation === false!
    lastRuntimeIntegrity = checkInstalledRuntimeIntegritySafe();

    if (!policy.requireActivation && (!lastRuntimeIntegrity.checked || lastRuntimeIntegrity.ok)) {
      mode = ENFORCER_MODES.DISABLED;
      allowRuntimeStart = true;
      runtimeStarted = true;
      return getPublicStatus();
    }

    const { status: vaultStatus } = readVaultStatusSafe({ advanceWatermark: true, nowMs });
    lastHealthCheckAtMs = clock.nowMs();

    const gate = evaluateColdBootGate({
      policy,
      vaultStatus,
      runtimeIntegrity: lastRuntimeIntegrity,
    });

    mode = gate.mode;
    allowRuntimeStart = gate.allowRuntimeStart;
    blockingCode = gate.blockingCode;
    blockingReason = gate.blockingReason;

    if (allowRuntimeStart) {
      runtimeStarted = true;
      loadAndVerifyCachedCertificate(vaultStatus);
      startBackgroundTimers();
    } else {
      runtimeStarted = false;
      emitAlarmSafe({
        severity: 'warn',
        action: 'LICENSE_COLD_BOOT_GATED',
        detail: `${blockingCode || mode}: ${blockingReason || 'Activation required before drivers start.'}`,
      });
    }

    return getPublicStatus();
  }

  /**
   * Called by host server immediately after `ensureRuntimeServicesStarted()` completes on cold boot (CA-L7).
   */
  function notifyRuntimeServicesReady() {
    if (closed || !runtimeStarted || !lastVaultStatus?.activated) return;
    emitAlarmSafe({
      severity: 'info',
      action: 'LICENSE_OFFLINE_BOOT_VERIFIED',
      detail: `Offline license verified for project "${policy.projectId}" (seat #${lastVaultStatus.seatNumber} ${lastVaultStatus.seatRole}, verifiedTagLimit=${lastVaultStatus.verifiedTagLimit}).`,
    });
    void runPeerSyncCycle();
  }

  async function finalizeCertificateInstallation(
    certificate,
    { activationMethod, expectedNonce = null, expectedLocalHostAnchor = null, nowMs = undefined } = {}
  ) {
    if (closed) {
      throw makeDomainError(503, 'SERVICE_CLOSED', 'Runtime license service is shutting down.');
    }
    if (!certificate || typeof certificate !== 'object' || !certificate.payload || !certificate.signatures) {
      throw makeDomainError(400, 'INVALID_CERTIFICATE', 'Activation response did not include a valid signed certificate.');
    }
    if (expectedNonce && certificate.payload.nonce !== expectedNonce) {
      throw makeDomainError(
        403,
        'NONCE_MISMATCH',
        'Activation certificate nonce does not match this activation request (possible replay).'
      );
    }

    // SECURITY (C-1): Enforce client-verifiable hardware binding (`localHostAnchor`) on EVERY installation
    // so copying PC-A's `.ngxlic` to PC-B is strictly rejected offline!
    const liveHw = refreshHardwareSummarySafe();
    const resolvedLocalAnchor = expectedLocalHostAnchor || (liveHw ? computeLocalHostAnchor(liveHw) : null);
    const certAnchor = typeof certificate.payload.localHostAnchor === 'string'
      ? certificate.payload.localHostAnchor.trim()
      : '';
    if (!certAnchor || !/^[a-f0-9]{64}$/i.test(certAnchor)) {
      throw makeDomainError(
        403,
        'HARDWARE_BINDING_MISSING',
        'Activation certificate is missing required localHostAnchor hardware binding claim.'
      );
    }
    if (!resolvedLocalAnchor || !constantTimeHexEqual(certAnchor, resolvedLocalAnchor)) {
      throw makeDomainError(
        403,
        'HARDWARE_BINDING_MISMATCH',
        'Activation certificate hardware binding does not match this PC (cross-PC .ngxlic cloning blocked).'
      );
    }

    // Install & verify Triple-Hybrid PQC signature, projectId, expiry, allowVm, certVersion, and localHostAnchor in Rust!
    let installedStatus;
    try {
      const opts = {
        vaultPath,
        projectId: policy.projectId,
        certificate,
        vendorPublicKey: policy.vendorPublicKey,
        expectedLocalHostAnchor: resolvedLocalAnchor,
        requireLocalHostAnchor: true,
        useRegistryAnchor: Boolean(useRegistryAnchor),
      };
      if (nowMs !== undefined && nowMs !== null) {
        opts.nowMs = nowMs;
      }
      installedStatus = enforcer.vaultInstallCert(opts);
    } catch (err) {
      const msg = String(err?.message || err || 'Certificate verification failed.');
      const isTamper = /TAMPER|SIGNATURE|HARDWARE|VM_NOT_ALLOWED|CERT_VERSION_DOWNGRADE|PROJECT/i.test(msg);
      throw makeDomainError(
        isTamper ? 403 : 400,
        isTamper ? 'CERTIFICATE_VERIFICATION_FAILED' : 'VAULT_INSTALL_FAILED',
        msg.slice(0, 400)
      );
    }

    lastVaultStatus = installedStatus;
    activeCertificate = certificate;
    try {
      certCache.saveSealedCertificate(certificate);
    } catch (cacheErr) {
      // Non-fatal: vault already committed; warn and keep in-memory activeCertificate (CA-M6)
      emitAlarmSafe({
        severity: 'warn',
        action: 'LICENSE_CERT_CACHE_WRITE_FAILED',
        detail: `Peer cert cache write failed: ${String(cacheErr?.message || cacheErr).slice(0, 200)}`,
      });
    }
    certCache.clearEphemeralKemKeys();
    peerEvaluations.clear();

    lastRuntimeIntegrity = checkInstalledRuntimeIntegritySafe();

    // SECURITY (H-2): If SCADA runtime is ALREADY running live, NEVER call evaluateColdBootGate() or flip allowRuntimeStart=false!
    if (runtimeStarted) {
      syncRunningStateAndAlarms({ nowMs: nowMs ?? clock.nowMs() });
      emitAlarmSafe({
        severity: 'info',
        action: activationMethod === 'airgap_offline' ? 'LICENSE_RENEWED_AIRGAP' : 'LICENSE_RENEWED_ONLINE',
        detail: `Renewed license certificate for project "${policy.projectId}" (certVersion=${installedStatus.certVersion}, verifiedTagLimit=${installedStatus.verifiedTagLimit}).`,
      });
      void runPeerSyncCycle();
      return {
        ok: true,
        activated: Boolean(installedStatus.activated),
        allowRuntimeStart: true,
        activationMethod,
        status: getPublicStatus(),
      };
    }

    // Cold-boot / first-run transition: evaluate gate BEFORE starting runtime services
    const gate = evaluateColdBootGate({
      policy,
      vaultStatus: installedStatus,
      runtimeIntegrity: lastRuntimeIntegrity,
    });

    if (gate.allowRuntimeStart) {
      // SECURITY (H-5 / CA-H1): Await onActivated() BEFORE flipping allowRuntimeStart=true & runtimeStarted=true!
      if (typeof onActivated === 'function') {
        await onActivated({
          projectId: policy.projectId,
          seat: installedStatus,
        });
      }
      if (closed) {
        throw makeDomainError(503, 'SERVICE_CLOSED', 'Runtime license service shut down during activation.');
      }
      mode = gate.mode;
      allowRuntimeStart = true;
      runtimeStarted = true;
      blockingCode = null;
      blockingReason = null;
      graceState = {
        active: false,
        startedAtMs: null,
        remainingMs: policy.graceWindowMs,
        expired: false,
        allowConfigMutations: true,
        allowTagExpansion: true,
        killPlcIo: false,
        keepDriversRunning: true,
        alarms: [],
      };
      lastEmittedAlarmSignature = '';

      startBackgroundTimers();
      emitAlarmSafe({
        severity: 'info',
        action: activationMethod === 'airgap_offline' ? 'LICENSE_ACTIVATED_AIRGAP' : 'LICENSE_ACTIVATED_ONLINE',
        detail: `Activated project "${policy.projectId}" via ${activationMethod} (seat #${installedStatus.seatNumber} ${installedStatus.seatRole}, verifiedTagLimit=${installedStatus.verifiedTagLimit}). Runtime now operates 100% offline.`,
      });
      void runPeerSyncCycle();
    } else {
      mode = gate.mode;
      allowRuntimeStart = false;
      blockingCode = gate.blockingCode;
      blockingReason = gate.blockingReason;
    }

    return {
      ok: true,
      activated: Boolean(installedStatus.activated),
      allowRuntimeStart,
      activationMethod,
      status: getPublicStatus(),
    };
  }

  /**
   * 4.1 First-Run Online Activation against Central License Server (Neon DB).
   */
  async function activateOnline(rawInput, { nowMs = undefined } = {}) {
    if (!policy.requireActivation) {
      return { ok: true, activated: true, allowRuntimeStart: true, status: getPublicStatus() };
    }
    if (activationInFlight) {
      throw makeDomainError(409, 'ACTIVATION_IN_PROGRESS', 'An activation attempt is already in progress.');
    }

    const input = validateOnlineActivationInput(rawInput, policy, { embeddedTlsPinsPresent });
    const pinCheck = enforcer.validatePinKey(input.licenseKey, 'NGX-LIC');
    if (!pinCheck?.ok) {
      throw makeDomainError(
        400,
        'INVALID_LICENSE_KEY',
        pinCheck?.error || 'Install License Key checksum or format is invalid (expected NGX-LIC-...).'
      );
    }

    activationInFlight = true;
    let clientKemPriv = null;
    try {
      const rawHw = refreshHardwareSummarySafe();
      if (!rawHw) {
        throw makeDomainError(500, 'HARDWARE_COLLECTION_FAILED', 'Failed to collect native hardware fingerprint signals.');
      }
      const expectedLocalHostAnchor = computeLocalHostAnchor(rawHw);

      const nonce = randomBytes(16).toString('hex');
      const includeHqc = Boolean(policy.vendorPublicKey.hqcPublicB64);
      let clientKemPub = null;
      if (typeof enforcer.generateClientKemKeypair === 'function') {
        const kemPair = enforcer.generateClientKemKeypair({ includeHqc });
        clientKemPub = kemPair.publicKeys;
        clientKemPriv = kemPair.privateKeys;
      }

      const reqPayload = {
        licenseKey: pinCheck.normalized || input.licenseKey,
        projectId: policy.projectId,
        ...(input.seatRole ? { seatRole: input.seatRole } : {}),
        ...(policy.buildId ? { buildId: policy.buildId } : {}),
        nonce,
        hardware: rawHw,
        machineHostname: rawHw.hostname || '',
        osInfo: rawHw.osInfo || '',
        ...(clientKemPub ? { clientKemPublicKeys: clientKemPub } : {}),
      };

      const authorityRes = await authorityGateway.activateOnline({
        licenseServerUrl: input.licenseServerUrl,
        payload: reqPayload,
        spkiPins: policy.tlsSpkiPins,
        allowInsecureHttp: input.allowInsecureHttp,
      });

      if (closed) {
        throw makeDomainError(503, 'SERVICE_CLOSED', 'Runtime license service shut down during activation.');
      }

      // SECURITY (H-3 / CA-L3): When client KEM keys were sent, REQUIRE sealedEnvelope & verify envelope context!
      let certificate = null;
      if (clientKemPriv) {
        if (!authorityRes?.sealedEnvelope || typeof authorityRes.sealedEnvelope !== 'object') {
          throw makeDomainError(
            502,
            'SEALED_ENVELOPE_REQUIRED',
            'Central License Server response missing required Hybrid-KEM sealedEnvelope.'
          );
        }
        const envCtx = String(authorityRes.sealedEnvelope?.header?.context || '');
        if (!envCtx.startsWith(`ngxlic:${policy.projectId}:`)) {
          throw makeDomainError(
            403,
            'ENVELOPE_CONTEXT_MISMATCH',
            'Sealed license envelope context does not match this SCADA project.'
          );
        }
        try {
          certificate = enforcer.openHybridKemEnvelope(authorityRes.sealedEnvelope, clientKemPriv);
        } catch (decErr) {
          throw makeDomainError(
            502,
            'ONLINE_DECRYPT_FAILED',
            `Failed to decrypt online activation envelope: ${String(decErr?.message || decErr).slice(0, 200)}`
          );
        }
      } else {
        certificate = authorityRes?.certificate || null;
      }

      return await finalizeCertificateInstallation(certificate, {
        activationMethod: 'online',
        expectedNonce: nonce,
        expectedLocalHostAnchor,
        nowMs,
      });
    } finally {
      if (clientKemPriv) {
        clientKemPriv.x25519PrivatePem = '';
        clientKemPriv.mlKemPrivatePem = '';
        clientKemPriv.hqcPrivateB64 = '';
      }
      activationInFlight = false;
    }
  }

  /**
   * 4.1 Air-Gapped Step 1: Generate `.req` activation request file (ALWAYS Hybrid-KEM encrypted to Vendor Public Key!).
   */
  function generateAirGapRequest(rawInput) {
    if (!policy.requireActivation) {
      throw makeDomainError(400, 'ACTIVATION_NOT_REQUIRED', 'Runtime license activation is not enabled for this build.');
    }
    const input = validateAirGapRequestInput(rawInput);
    const pinCheck = enforcer.validatePinKey(input.licenseKey, 'NGX-LIC');
    if (!pinCheck?.ok) {
      throw makeDomainError(
        400,
        'INVALID_LICENSE_KEY',
        pinCheck?.error || 'Install License Key checksum or format is invalid (expected NGX-LIC-...).'
      );
    }

    const rawHw = refreshHardwareSummarySafe();
    if (!rawHw) {
      throw makeDomainError(500, 'HARDWARE_COLLECTION_FAILED', 'Failed to collect native hardware fingerprint signals.');
    }

    const canSealToVendor = Boolean(
      policy.vendorPublicKey.x25519PublicPem && policy.vendorPublicKey.mlKemPublicPem
    );
    if (!canSealToVendor) {
      throw makeDomainError(
        500,
        'VENDOR_KEM_KEYS_MISSING',
        'Policy vendorPublicKey is missing X25519/ML-KEM public keys required to encrypt air-gap .req files.'
      );
    }

    const nonce = randomBytes(16).toString('hex');
    const includeHqc = Boolean(policy.vendorPublicKey.hqcPublicB64);
    let clientKemPub = null;
    if (typeof enforcer.generateClientKemKeypair === 'function') {
      const kemPair = enforcer.generateClientKemKeypair({ includeHqc });
      clientKemPub = kemPair.publicKeys;
      // Persist ephemeral client KEM private keys + nonce inside DPAPI (H-3)
      certCache.saveEphemeralKemKeys({
        privateKeys: kemPair.privateKeys,
        nonce,
        createdAtMs: clock.nowMs(),
      });
    }

    const reqPayload = buildAirGapRequestPayload({
      licenseKey: pinCheck.normalized || input.licenseKey,
      projectId: policy.projectId,
      seatRole: input.seatRole,
      buildId: policy.buildId,
      nonce,
      hardware: rawHw,
      clientKemPublicKeys: clientKemPub,
      nowIso: clock.nowIso(),
    });

    const vendorRecipientKeys = {
      x25519PublicPem: policy.vendorPublicKey.x25519PublicPem,
      mlKemPublicPem: policy.vendorPublicKey.mlKemPublicPem,
      ...(policy.vendorPublicKey.hqcPublicB64 ? { hqcPublicB64: policy.vendorPublicKey.hqcPublicB64 } : {}),
    };
    const envelope = enforcer.sealHybridKemEnvelope(
      reqPayload,
      vendorRecipientKeys,
      `airgap-req:${policy.projectId}`
    );
    const requestDocument = {
      format: 'ngxreq.v2',
      projectId: policy.projectId,
      keyId: policy.vendorPublicKey.keyId,
      encrypted: true,
      generatedAt: clock.nowIso(),
      envelope,
    };

    const slug = policy.projectId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 48) || 'scada';
    return {
      ok: true,
      filename: `${slug}-activation.req`,
      encrypted: true,
      requestDocument,
    };
  }

  /**
   * 4.1 Air-Gapped Step 2: Import `.ngxlic` signed activation certificate completely offline!
   * Enforces hardware binding (`localHostAnchor`) AND pending `.req` nonce/KEM binding (C-1 / H-3).
   */
  async function importAirGapLicense(rawInput, { nowMs = undefined } = {}) {
    if (!policy.requireActivation) {
      return { ok: true, activated: true, allowRuntimeStart: true, status: getPublicStatus() };
    }
    if (activationInFlight) {
      throw makeDomainError(409, 'ACTIVATION_IN_PROGRESS', 'An activation attempt is already in progress.');
    }

    const parsed = validateAirGapImportInput(rawInput);
    activationInFlight = true;
    try {
      const pendingSession = certCache.loadEphemeralKemKeys(nowMs ?? clock.nowMs());
      let certificate = null;
      let expectedNonce = pendingSession?.nonce || null;

      if (parsed.kind === 'sealed_envelope') {
        if (!pendingSession?.privateKeys) {
          throw makeDomainError(
            400,
            'MISSING_AIRGAP_KEM_KEY',
            'This .ngxlic file is encrypted to a client KEM key that is not present (or expired) on this PC. Generate a fresh .req file on this PC and re-issue .ngxlic.'
          );
        }
        const envCtx = String(parsed.sealedEnvelope?.header?.context || '');
        if (!envCtx.startsWith(`ngxlic:${policy.projectId}:`)) {
          throw makeDomainError(
            403,
            'ENVELOPE_CONTEXT_MISMATCH',
            'Sealed .ngxlic envelope context does not match this SCADA project.'
          );
        }
        try {
          certificate = enforcer.openHybridKemEnvelope(parsed.sealedEnvelope, pendingSession.privateKeys);
        } catch (err) {
          throw makeDomainError(
            403,
            'AIRGAP_DECRYPT_FAILED',
            `Failed to decrypt .ngxlic envelope on this PC: ${String(err?.message || err).slice(0, 200)}`
          );
        }
      } else {
        // If a pending air-gap KEM session exists, require sealedEnvelope decryption (blocks downgrade to unencrypted cert!)
        if (pendingSession?.privateKeys && pendingSession?.nonce) {
          throw makeDomainError(
            403,
            'SEALED_ENVELOPE_REQUIRED',
            'An encrypted air-gap .req session is active on this PC; import the matching Hybrid-KEM sealedEnvelope .ngxlic file.'
          );
        }
        certificate = parsed.certificate;
      }

      return await finalizeCertificateInstallation(certificate, {
        activationMethod: 'airgap_offline',
        expectedNonce,
        nowMs,
      });
    } finally {
      activationInFlight = false;
    }
  }

  /**
   * 4.2 Periodic Fixed-Offline Runtime Enforcer Check (ZERO internet calls!).
   */
  function runOfflineHealthCheck({ nowMs = undefined } = {}) {
    if (!policy.requireActivation || !runtimeStarted) {
      return getPublicStatus();
    }
    const effectiveNowMs = nowMs ?? clock.nowMs();
    readVaultStatusSafe({ advanceWatermark: true, nowMs });
    lastRuntimeIntegrity = checkInstalledRuntimeIntegritySafe();
    lastHealthCheckAtMs = effectiveNowMs;
    syncRunningStateAndAlarms({ nowMs: effectiveNowMs });
    return getPublicStatus();
  }

  function loadAppliedUnlockHistorySafe() {
    if (typeof certCache.loadAppliedUnlockRecords !== 'function') return [];
    try {
      const list = certCache.loadAppliedUnlockRecords();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function listAppliedTagUnlocks() {
    return loadAppliedUnlockHistorySafe().map((r) => ({
      grantId: r.grantId,
      unlockId: r.unlockId || '',
      unlockSeq: Number(r.unlockSeq || 0),
      previousTagLimit: Number(r.previousTagLimit || 0),
      deltaTags: Number(r.deltaTags || 0),
      newTagLimit: Number(r.newTagLimit || 0),
      scope: r.scope || 'license_all_seats',
      poNumber: r.poNumber || '',
      note: r.note || '',
      appliedBy: r.appliedBy || 'engineer',
      appliedAt: r.appliedAt || null,
      source: r.source || 'local',
    }));
  }

  function parseAlreadyUsedDetails(errMsg, parsedInput) {
    const history = loadAppliedUnlockHistorySafe();
    const matched = history.find(
      (r) =>
        (parsedInput?.grantId && r.grantId === parsedInput.grantId) ||
        (parsedInput?.unlockId && r.unlockId === parsedInput.unlockId) ||
        (parsedInput?.unlockSeq && Number(r.unlockSeq) === Number(parsedInput.unlockSeq))
    );

    const m = /grant\s+"([^"]+)"\s+was already applied by\s+"([^"]+)"\s+at\s+(\d+)/i.exec(errMsg);
    const grantId = (m && m[1]) || matched?.grantId || parsedInput?.grantId || '';
    const appliedBy = (m && m[2]) || matched?.appliedBy || 'unknown';
    const rawTsMs = m ? Number(m[3]) : (matched?.appliedAtMs ?? null);
    const appliedAt =
      Number.isFinite(rawTsMs) && rawTsMs > 0
        ? new Date(rawTsMs).toISOString()
        : (matched?.appliedAt || null);

    const detailMsg = appliedAt
      ? `Tag limit unlock grant "${grantId || 'unknown'}" was already applied by "${appliedBy}" at ${appliedAt}.`
      : `Tag limit unlock grant "${grantId || 'unknown'}" was already applied on this runtime.`;

    const err = makeDomainError(409, 'ALREADY_USED', detailMsg);
    err.grantId = grantId;
    err.appliedBy = appliedBy;
    err.appliedAt = appliedAt;
    return err;
  }

  /**
   * 5.1 Apply a Triple-Hybrid PQC signed offline +N Tag Limit Unlock Token (`NGX-PQC-QUOTA-V2...`).
   * - 100% offline verification via compiled native Rust N-API enforcer (`vaultApplyTagUnlock`)
   * - Strict one-time `grantId` & monotonic `unlockSeq` guard -> 409 ALREADY_USED with actor & timestamp
   * - Dynamically upgrades `verifiedTagLimit` (previousTagLimit -> newTagLimit) with ZERO restart
   * - Automatically propagates `license_all_seats` tokens to Standby peers over LAN HMAC peer-sync!
   */
  async function applyTagLimitUnlock(
    rawInput,
    { actor = 'engineer', nowMs = undefined, source = 'local', triggerPeerSync = true } = {}
  ) {
    if (closed) {
      throw makeDomainError(503, 'SERVICE_CLOSED', 'Runtime license service is shutting down.');
    }
    if (!policy.requireActivation) {
      throw makeDomainError(400, 'ACTIVATION_NOT_REQUIRED', 'Hardened runtime license enforcer is not active on this build.');
    }
    if (!lastVaultStatus?.activated || !allowRuntimeStart) {
      throw makeDomainError(409, 'NOT_ACTIVATED', 'Runtime license must be activated before applying a Tag Limit Unlock key.');
    }
    if (!graceState.allowTagExpansion) {
      throw makeDomainError(
        403,
        'LICENSE_SAFETY_GRACE_CONFIG_LOCKED',
        'Tag quota upgrades are locked while IEC 62443 Safety-First License Grace is active.'
      );
    }
    if (tagUnlockInFlight) {
      throw makeDomainError(409, 'TAG_UNLOCK_IN_PROGRESS', 'A Tag Limit Unlock operation is already in progress.');
    }

    const parsed = validateTagLimitUnlockInput(rawInput);
    const cleanActor = typeof actor === 'string' && actor.trim() ? actor.trim().slice(0, 120) : 'engineer';

    tagUnlockInFlight = true;
    let receipt = null;
    try {
      const opts = {
        vaultPath,
        projectId: policy.projectId,
        rawToken: parsed.rawToken,
        vendorPublicKey: policy.vendorPublicKey,
        appliedBy: cleanActor,
        useRegistryAnchor: Boolean(useRegistryAnchor),
      };
      if (nowMs !== undefined && nowMs !== null) {
        opts.nowMs = nowMs;
      }

      let rawReceipt;
      try {
        rawReceipt = enforcer.vaultApplyTagUnlock(opts);
      } catch (err) {
        const msg = String(err?.message || err || 'Tag limit unlock verification failed.');
        if (/ALREADY_USED/i.test(msg)) {
          throw parseAlreadyUsedDetails(msg, parsed);
        }
        if (/TAG_UNLOCK_EXPIRED/i.test(msg)) {
          throw makeDomainError(403, 'TAG_UNLOCK_EXPIRED', msg.slice(0, 400));
        }
        if (/different SCADA project/i.test(msg)) {
          throw makeDomainError(403, 'TAG_UNLOCK_PROJECT_MISMATCH', msg.slice(0, 400));
        }
        if (/different install license/i.test(msg)) {
          throw makeDomainError(403, 'TAG_UNLOCK_LICENSE_MISMATCH', msg.slice(0, 400));
        }
        if (/different PC seat|scope/i.test(msg)) {
          throw makeDomainError(403, 'TAG_UNLOCK_SCOPE_MISMATCH', msg.slice(0, 400));
        }
        const isSecurity = /CRYPTO|SIGNATURE|TAMPER|EXPIRED|VERIFY|FORBIDDEN/i.test(msg);
        throw makeDomainError(
          isSecurity ? 403 : 400,
          isSecurity ? 'TAG_UNLOCK_VERIFICATION_FAILED' : 'TAG_UNLOCK_INVALID',
          msg.slice(0, 400)
        );
      }

      const appliedAtMs = Number(rawReceipt?.appliedAtMs || clock.nowMs());
      const appliedAt = new Date(appliedAtMs).toISOString();
      receipt = {
        grantId: String(rawReceipt.grantId || parsed.grantId),
        unlockId: String(rawReceipt.unlockId || parsed.unlockId),
        unlockSeq: Number(rawReceipt.unlockSeq || parsed.unlockSeq || 0),
        previousTagLimit: Number(rawReceipt.previousTagLimit || 0),
        deltaTags: Number(rawReceipt.deltaTags || 0),
        newTagLimit: Number(rawReceipt.newTagLimit || 0),
        scope: parsed.scope || 'license_all_seats',
        poNumber: parsed.poNumber || '',
        note: parsed.note || '',
        appliedBy: String(rawReceipt.appliedBy || cleanActor),
        appliedAtMs,
        appliedAt,
        source,
      };

      // Refresh vault status immediately from compiled native Rust vault
      readVaultStatusSafe({ advanceWatermark: false, nowMs: appliedAtMs });

      // Persist DPAPI-sealed unlock record (+ raw signed token for license_all_seats Standby LAN sync)
      if (typeof certCache.appendAppliedUnlockRecord === 'function') {
        try {
          certCache.appendAppliedUnlockRecord({
            ...receipt,
            rawToken: parsed.scope === 'license_all_seats' ? parsed.rawToken : null,
          });
        } catch (cacheErr) {
          emitAlarmSafe({
            severity: 'warn',
            action: 'LICENSE_UNLOCK_CACHE_WRITE_FAILED',
            detail: `Failed to cache unlock receipt for Standby sync: ${String(cacheErr?.message || cacheErr).slice(0, 200)}`,
          });
        }
      }

      if (typeof onTagQuotaUpgraded === 'function') {
        try {
          await onTagQuotaUpgraded({
            projectId: policy.projectId,
            ...receipt,
          });
        } catch {
          // Non-fatal: vault already committed authoritative verifiedTagLimit
        }
      }

      emitAlarmSafe({
        severity: 'info',
        action: source === 'peer_sync' ? 'LICENSE_TAG_LIMIT_SYNCED_FROM_PEER' : 'LICENSE_TAG_LIMIT_UNLOCKED',
        detail: `Tag limit upgraded ${receipt.previousTagLimit} -> ${receipt.newTagLimit} (+${receipt.deltaTags} tags, grantId=${receipt.grantId}, seq=${receipt.unlockSeq}) by "${receipt.appliedBy}".`,
        metadata: {
          grantId: receipt.grantId,
          unlockSeq: receipt.unlockSeq,
          previousTagLimit: receipt.previousTagLimit,
          deltaTags: receipt.deltaTags,
          newTagLimit: receipt.newTagLimit,
          appliedBy: receipt.appliedBy,
          appliedAt: receipt.appliedAt,
          source,
        },
      });
    } finally {
      tagUnlockInFlight = false;
    }

    let peerSyncResult = null;
    if (triggerPeerSync && parsed.scope === 'license_all_seats') {
      try {
        peerSyncResult = await runPeerSyncCycle({ waitForInFlight: true });
      } catch {
        peerSyncResult = null;
      }
    }

    return {
      ok: true,
      receipt,
      verifiedTagLimit: Number(lastVaultStatus?.verifiedTagLimit || receipt.newTagLimit),
      highestUnlockSeq: Number(lastVaultStatus?.highestUnlockSeq || receipt.unlockSeq),
      peerSync: peerSyncResult,
      status: getPublicStatus(),
    };
  }

  function syncUnlockTokensFromVerifiedPeer(peerNodeId, appliedUnlockTokens = []) {
    if (!Array.isArray(appliedUnlockTokens) || appliedUnlockTokens.length === 0) {
      return [];
    }
    if (!lastVaultStatus?.activated || !graceState.allowTagExpansion) {
      return [];
    }
    if (tagUnlockInFlight) {
      // Skip cleanly while a local unlock is in flight; next peer-sync cycle will retry.
      return [];
    }

    // Parse & sort by unlockSeq ASC so out-of-order peer envelopes never skip lower seqs!
    const parsedCandidates = [];
    for (const rawTok of appliedUnlockTokens.slice(0, 64)) {
      try {
        const parsed = validateTagLimitUnlockInput({ rawToken: rawTok });
        if (parsed.scope === 'license_all_seats') {
          parsedCandidates.push(parsed);
        }
      } catch {
        // Ignore malformed/unsupported entries
      }
    }
    if (parsedCandidates.length === 0) {
      return [];
    }
    parsedCandidates.sort((a, b) => Number(a.unlockSeq || 0) - Number(b.unlockSeq || 0));

    tagUnlockInFlight = true;
    const synced = [];
    try {
      for (const parsed of parsedCandidates) {
        const localSeq = Number(lastVaultStatus?.highestUnlockSeq || 0);
        if (parsed.unlockSeq && parsed.unlockSeq <= localSeq) continue;

        try {
          const rawReceipt = enforcer.vaultApplyTagUnlock({
            vaultPath,
            projectId: policy.projectId,
            rawToken: parsed.rawToken,
            vendorPublicKey: policy.vendorPublicKey,
            appliedBy: `standby-sync:${String(peerNodeId || 'peer').slice(0, 64)}`,
            useRegistryAnchor: Boolean(useRegistryAnchor),
          });
          const appliedAtMs = Number(rawReceipt?.appliedAtMs || clock.nowMs());
          const appliedAt = new Date(appliedAtMs).toISOString();
          const receipt = {
            grantId: String(rawReceipt.grantId || parsed.grantId),
            unlockId: String(rawReceipt.unlockId || parsed.unlockId),
            unlockSeq: Number(rawReceipt.unlockSeq || parsed.unlockSeq || 0),
            previousTagLimit: Number(rawReceipt.previousTagLimit || 0),
            deltaTags: Number(rawReceipt.deltaTags || 0),
            newTagLimit: Number(rawReceipt.newTagLimit || 0),
            scope: parsed.scope,
            poNumber: parsed.poNumber || '',
            note: parsed.note || '',
            appliedBy: String(rawReceipt.appliedBy || `standby-sync:${peerNodeId}`),
            appliedAtMs,
            appliedAt,
            source: 'peer_sync',
          };
          readVaultStatusSafe({ advanceWatermark: false, nowMs: appliedAtMs });
          if (typeof certCache.appendAppliedUnlockRecord === 'function') {
            try {
              certCache.appendAppliedUnlockRecord({ ...receipt, rawToken: parsed.rawToken });
            } catch {}
          }
          if (typeof onTagQuotaUpgraded === 'function') {
            try {
              Promise.resolve(onTagQuotaUpgraded({ projectId: policy.projectId, ...receipt })).catch(() => {});
            } catch {}
          }
          emitAlarmSafe({
            severity: 'info',
            action: 'LICENSE_TAG_LIMIT_SYNCED_FROM_PEER',
            detail: `Auto-synced signed +${receipt.deltaTags} tag limit unlock (${receipt.previousTagLimit} -> ${receipt.newTagLimit}, grantId=${receipt.grantId}) from verified peer "${peerNodeId}".`,
            metadata: {
              grantId: receipt.grantId,
              unlockSeq: receipt.unlockSeq,
              previousTagLimit: receipt.previousTagLimit,
              deltaTags: receipt.deltaTags,
              newTagLimit: receipt.newTagLimit,
              peerNodeId,
            },
          });
          synced.push(receipt);
        } catch {
          // Already applied, incompatible seat/license, or forged -> safely ignored without interrupting sync
        }
      }
    } finally {
      tagUnlockInFlight = false;
    }
    return synced;
  }

  const MAX_PEER_SYNC_UNLOCK_BYTES = 320 * 1024;

  function buildLocalPeerSyncEnvelope({ peerHighestUnlockSeq = 0 } = {}) {
    const clusterCtx = getRedundancyClusterContext() || {};
    const localNodeId = String(clusterCtx.localNodeId || cachedHwSummary?.hostname || 'local-node').trim();
    const minSeq = Number.isInteger(peerHighestUnlockSeq) && peerHighestUnlockSeq > 0 ? peerHighestUnlockSeq : 0;

    // Filter to tokens newer than peer's highestUnlockSeq, sorted ASC, bounded by MAX_PEER_SYNC_UNLOCK_BYTES
    // so Standby catches up incrementally without ever hitting HTTP 413 PAYLOAD_TOO_LARGE!
    const candidates = loadAppliedUnlockHistorySafe()
      .filter(
        (r) =>
          r &&
          r.scope === 'license_all_seats' &&
          typeof r.rawToken === 'string' &&
          r.rawToken.startsWith('NGX-PQC-QUOTA-V2.') &&
          Number(r.unlockSeq || 0) > minSeq
      )
      .sort((a, b) => Number(a.unlockSeq || 0) - Number(b.unlockSeq || 0));

    const appliedUnlockTokens = [];
    let totalBytes = 0;
    for (const r of candidates) {
      const tokLen = Buffer.byteLength(r.rawToken, 'utf8') + 4;
      if (appliedUnlockTokens.length > 0 && totalBytes + tokLen > MAX_PEER_SYNC_UNLOCK_BYTES) {
        break;
      }
      appliedUnlockTokens.push(r.rawToken);
      totalBytes += tokLen;
    }

    return {
      schema: REDUNDANT_PEER_SYNC_SCHEMA,
      projectId: policy.projectId,
      nodeId: localNodeId,
      timestampMs: clock.nowMs(),
      certificate: activeCertificate,
      verifiedTagLimit: Number(lastVaultStatus?.verifiedTagLimit || 0),
      highestUnlockSeq: Number(lastVaultStatus?.highestUnlockSeq || 0),
      appliedUnlockTokens,
    };
  }

  function verifyAndRecordPeerCertificate({
    peerNodeId,
    peerCert,
    peerVerifiedTagLimit,
    peerHighestUnlockSeq,
    peerAppliedUnlockTokens = [],
    nowMs = clock.nowMs(),
  }) {
    let sigOk = false;
    let sigError = null;
    if (peerCert && peerCert.payload && peerCert.signatures) {
      try {
        const res = enforcer.verifyHybridPayload(
          DOMAIN_SEPARATORS.LICENSE_CERT,
          peerCert.payload,
          peerCert.signatures,
          policy.vendorPublicKey
        );
        sigOk = Boolean(res?.ok);
        sigError = res?.error || null;
      } catch (err) {
        sigOk = false;
        sigError = String(err?.message || err || 'PQC verification error');
      }
    } else {
      sigError = 'Peer certificate payload or signatures missing.';
    }

    const clusterCtx = getRedundancyClusterContext() || {};
    const localNodeId = String(clusterCtx.localNodeId || cachedHwSummary?.hostname || 'local-node').trim();

    let evaluation = evaluateRedundantPairCertificate({
      localCert: activeCertificate,
      localNodeId,
      localVerifiedTagLimit: lastVaultStatus?.verifiedTagLimit ?? null,
      localHighestUnlockSeq: lastVaultStatus?.highestUnlockSeq ?? 0,
      peerCert,
      peerNodeId,
      peerSignatureVerified: sigOk,
      peerSignatureError: sigError,
      peerVerifiedTagLimit,
      peerHighestUnlockSeq,
      nowMs,
    });

    // 5.1 Standby Auto-Sync: ONLY accept vendor-signed license_all_seats unlock tokens from a cryptographically
    // verified, non-duplicate same-license redundancy peer!
    let syncedUnlocks = [];
    if (
      evaluation.verified &&
      !evaluation.duplicateSeatDetected &&
      Array.isArray(peerAppliedUnlockTokens) &&
      peerAppliedUnlockTokens.length > 0
    ) {
      syncedUnlocks = syncUnlockTokensFromVerifiedPeer(peerNodeId, peerAppliedUnlockTokens);
      if (syncedUnlocks.length > 0) {
        evaluation = evaluateRedundantPairCertificate({
          localCert: activeCertificate,
          localNodeId,
          localVerifiedTagLimit: lastVaultStatus?.verifiedTagLimit ?? null,
          localHighestUnlockSeq: lastVaultStatus?.highestUnlockSeq ?? 0,
          peerCert,
          peerNodeId,
          peerSignatureVerified: sigOk,
          peerSignatureError: sigError,
          peerVerifiedTagLimit,
          peerHighestUnlockSeq,
          nowMs,
        });
      }
    }

    peerEvaluations.set(peerNodeId, {
      ...evaluation,
      syncedUnlockCount: syncedUnlocks.length,
      lastCheckedAtMs: nowMs,
    });
    prunePeerEvaluations();
    lastPeerSyncAtMs = nowMs;

    if (runtimeStarted) {
      syncRunningStateAndAlarms({ nowMs });
    }

    return evaluation;
  }

  /**
   * 4.2 / 5.1 Handle incoming HMAC-authenticated LAN peer license & tag-unlock sync from Primary/Standby partner.
   */
  function handleIncomingPeerSync(rawPayload, { fromNodeId = '', authTimestampMs = null } = {}) {
    const payload = validatePeerSyncPayload(rawPayload);
    if (fromNodeId && payload.nodeId !== fromNodeId) {
      throw makeDomainError(403, 'PEER_NODE_ID_MISMATCH', 'Peer sync body nodeId does not match HMAC-authenticated nodeId.');
    }
    if (payload.projectId !== policy.projectId) {
      throw makeDomainError(403, 'PEER_PROJECT_MISMATCH', 'Peer sync body projectId does not match this runtime project.');
    }
    if (Number.isFinite(authTimestampMs) && Math.abs(payload.timestampMs - authTimestampMs) > DEFAULTS.PEER_REPLAY_WINDOW_MS) {
      throw makeDomainError(401, 'PEER_TIMESTAMP_MISMATCH', 'Peer sync body timestampMs diverges from authenticated header timestamp.');
    }

    const evaluation = verifyAndRecordPeerCertificate({
      peerNodeId: payload.nodeId,
      peerCert: payload.certificate,
      peerVerifiedTagLimit: payload.verifiedTagLimit,
      peerHighestUnlockSeq: payload.highestUnlockSeq,
      peerAppliedUnlockTokens: payload.appliedUnlockTokens,
    });

    return {
      ok: true,
      evaluation,
      localPeerSync: activeCertificate
        ? buildLocalPeerSyncEnvelope({ peerHighestUnlockSeq: payload.highestUnlockSeq })
        : null,
    };
  }

  /**
   * 4.2 / 5.1 Proactively sync license certificates & tag-limit unlocks with configured LAN Redundancy peers (ZERO internet!).
   */
  async function runPeerSyncCycle({ waitForInFlight = false } = {}) {
    if (closed || !policy.requireActivation || !runtimeStarted || !activeCertificate) {
      return { ok: true, skipped: true, peers: [] };
    }
    if (peerSyncInFlight) {
      if (waitForInFlight && peerSyncInFlightPromise) {
        try {
          await peerSyncInFlightPromise;
        } catch {}
        if (closed) return { ok: true, skipped: true, peers: [] };
      } else {
        return { ok: true, skipped: true, reason: 'PEER_SYNC_IN_FLIGHT', peers: [] };
      }
    }
    if (peerSyncInFlight) {
      return { ok: true, skipped: true, reason: 'PEER_SYNC_IN_FLIGHT', peers: [] };
    }
    prunePeerEvaluations();

    const clusterCtx = getRedundancyClusterContext();
    if (!clusterCtx || !clusterCtx.enabled || !Array.isArray(clusterCtx.peers) || clusterCtx.peers.length === 0) {
      return { ok: true, skipped: true, peers: [] };
    }
    if (!clusterCtx.clusterSecret || String(clusterCtx.clusterSecret).trim().length < 16) {
      return { ok: false, skipped: true, reason: 'MISSING_CLUSTER_SECRET', peers: [] };
    }

    peerSyncInFlight = true;
    const execPromise = (async () => {
      try {
        const allowedBaseUrls = Array.isArray(clusterCtx.allowedBaseUrls) ? clusterCtx.allowedBaseUrls : [];
        const results = [];

        for (const peer of clusterCtx.peers) {
          if (closed) break;
          if (!peer || !peer.id || peer.id === clusterCtx.localNodeId) continue;
          const knownPeerSeq = Number(peerEvaluations.get(peer.id)?.peerHighestUnlockSeq || 0);
          const outboundPayload = buildLocalPeerSyncEnvelope({ peerHighestUnlockSeq: knownPeerSeq });
          const res = await peerSync.sendPeerSync({
            peer,
            allowedBaseUrls,
            payload: outboundPayload,
            clusterSecret: clusterCtx.clusterSecret,
            localNodeId: clusterCtx.localNodeId,
            clusterId: clusterCtx.clusterId || '',
          });
          if (closed) break;

          if (res.ok && res.data?.localPeerSync?.certificate) {
            const evalRes = verifyAndRecordPeerCertificate({
              peerNodeId: peer.id,
              peerCert: res.data.localPeerSync.certificate,
              peerVerifiedTagLimit: res.data.localPeerSync.verifiedTagLimit,
              peerHighestUnlockSeq: res.data.localPeerSync.highestUnlockSeq,
              peerAppliedUnlockTokens: res.data.localPeerSync.appliedUnlockTokens || [],
            });
            results.push({ peerId: peer.id, reachable: true, evaluation: evalRes });
          } else {
            results.push({
              peerId: peer.id,
              reachable: false,
              code: res.code || 'UNREACHABLE',
              error: res.error || 'Peer unreachable',
            });
          }
        }

        return { ok: true, skipped: false, peers: results };
      } finally {
        peerSyncInFlight = false;
        peerSyncInFlightPromise = null;
      }
    })();
    peerSyncInFlightPromise = execPromise;
    return execPromise;
  }

  function getRedundancyPairSummary() {
    prunePeerEvaluations();
    const clusterCtx = getRedundancyClusterContext();
    const configured = Boolean(clusterCtx?.enabled && Array.isArray(clusterCtx?.peers) && clusterCtx.peers.length > 0);
    const peers = [...peerEvaluations.values()].map((p) => ({
      peerNodeId: p.peerNodeId,
      verified: p.verified,
      status: p.status,
      duplicateSeatDetected: p.duplicateSeatDetected,
      tagQuotaSyncLag: p.tagQuotaSyncLag,
      peerSeatNumber: p.peerSeatNumber,
      peerSeatRole: p.peerSeatRole,
      peerEffectiveTagLimit: p.peerEffectiveTagLimit,
      peerHighestUnlockSeq: p.peerHighestUnlockSeq,
      lastCheckedAtMs: p.lastCheckedAtMs,
    }));
    const duplicateSeatDetected = peers.some((p) => p.duplicateSeatDetected);
    const allVerified = peers.length > 0 && peers.every((p) => p.verified);
    return {
      configured,
      localNodeId: clusterCtx?.localNodeId || null,
      status: duplicateSeatDetected
        ? 'DUPLICATE_SEAT_DETECTED'
        : (allVerified ? 'PAIR_VERIFIED' : (configured ? 'AWAITING_PEER_SYNC' : 'STANDALONE')),
      duplicateSeatDetected,
      peers,
      lastSyncAt: lastPeerSyncAtMs ? new Date(lastPeerSyncAtMs).toISOString() : null,
    };
  }

  function getMinimalPublicStatus() {
    return {
      ok: true,
      enabled: policy.requireActivation,
      requireActivation: policy.requireActivation,
      activated: Boolean(lastVaultStatus?.activated),
      allowRuntimeStart,
      runtimeStarted,
      mode,
      projectId: policy.projectId,
      projectName: policy.projectName,
      graceActive: graceState.active,
    };
  }

  function getPublicStatus() {
    const vs = lastVaultStatus;
    const certPayload = activeCertificate?.payload || null;
    const redundancyPair = getRedundancyPairSummary();
    return {
      ok: true,
      enabled: policy.requireActivation,
      requireActivation: policy.requireActivation,
      activated: Boolean(vs?.activated),
      allowRuntimeStart,
      runtimeStarted,
      offlineForever: policy.allowOfflineForeverAfterActivation,
      mode,
      projectId: policy.projectId,
      projectName: policy.projectName,
      version: policy.version,
      buildId: policy.buildId,
      licenseAuthorityUrlHint: policy.licenseAuthorityUrlHint,
      allowInsecureHttp: policy.allowInsecureHttp,
      vendorKeyId: policy.vendorPublicKey.keyId,
      vendorKeyFingerprint: policy.vendorPublicKey.publicFingerprint,
      blockingCode,
      blockingReason,
      seat: vs?.activated
        ? {
            certId: vs.certId || certPayload?.certId || null,
            certVersion: vs.certVersion || certPayload?.certVersion || 1,
            licenseId: vs.licenseId || certPayload?.licenseId || null,
            activationId: vs.activationId || certPayload?.activationId || null,
            seatNumber: vs.seatNumber || certPayload?.seatNumber || null,
            seatRole: vs.seatRole || certPayload?.seatRole || null,
            maxSeats: certPayload?.maxSeats ?? null,
            redundancyMode: certPayload?.redundancyMode || null,
            licenseType: certPayload?.licenseType || null,
            verifiedTagLimit: Number(vs.verifiedTagLimit || certPayload?.effectiveTagLimit || 0),
            highestUnlockSeq: Number(vs.highestUnlockSeq || 0),
            expiresAt: vs.expiresAtMs ? new Date(vs.expiresAtMs).toISOString() : (certPayload?.expiresAt || null),
            expired: Boolean(vs.expired),
          }
        : null,
      hardwareSummary: cachedHwSummary || buildSafeHardwareSummary(null),
      vault: vs
        ? {
            state: vs.state,
            ok: Boolean(vs.ok),
            rollbackDetected: Boolean(vs.rollbackDetected),
            clockTamperDetected: Boolean(vs.clockTamperDetected),
            monotonicSeq: vs.monotonicSeq ?? 0,
            lastCheckedAt: lastHealthCheckAtMs ? new Date(lastHealthCheckAtMs).toISOString() : null,
          }
        : null,
      runtimeIntegrity: {
        checked: Boolean(lastRuntimeIntegrity?.checked),
        ok: Boolean(lastRuntimeIntegrity?.ok),
      },
      grace: {
        active: graceState.active,
        startedAt: graceState.startedAtMs ? new Date(graceState.startedAtMs).toISOString() : null,
        remainingMs: graceState.remainingMs,
        expired: graceState.expired,
        killPlcIo: false,
        keepDriversRunning: true,
        allowConfigMutations: graceState.allowConfigMutations,
        allowTagExpansion: graceState.allowTagExpansion,
        alarms: graceState.alarms,
      },
      redundancyPair,
      appliedTagUnlocks: listAppliedTagUnlocks(),
    };
  }

  function getHealthSummary() {
    const pairSummary = getRedundancyPairSummary();
    return {
      enforced: policy.requireActivation,
      activationRequired: policy.requireActivation,
      activated: Boolean(lastVaultStatus?.activated),
      allowRuntimeStart,
      mode,
      graceActive: graceState.active,
      allowConfigMutations: graceState.allowConfigMutations,
      duplicateSeatDetected:
        pairSummary.duplicateSeatDetected ||
        graceState.alarms.some(
          (a) =>
            a.code === 'LICENSE_DUPLICATE_SEAT_DETECTED' ||
            a.code === 'LICENSE_DUPLICATE_ROLE_CONFLICT' ||
            a.code === 'LICENSE_DUPLICATE_NODE_ID_CONFLICT'
        ),
      verifiedTagLimit: lastVaultStatus?.activated ? Number(lastVaultStatus.verifiedTagLimit || 0) : null,
    };
  }

  function close() {
    closed = true;
    stopBackgroundTimers();
  }

  return Object.freeze({
    policy,
    initializeColdBoot,
    notifyRuntimeServicesReady,
    getMinimalPublicStatus,
    getPublicStatus,
    getHealthSummary,
    isEnforced: () => policy.requireActivation,
    isRuntimeAllowedToStart: () => allowRuntimeStart,
    isConfigMutationAllowed: () => !policy.requireActivation || (allowRuntimeStart && graceState.allowConfigMutations),
    isTagExpansionAllowed: () => !policy.requireActivation || (allowRuntimeStart && graceState.allowTagExpansion),
    isActivated: () => Boolean(lastVaultStatus?.activated),
    getVaultId: () => (lastVaultStatus?.vaultId ? String(lastVaultStatus.vaultId) : null),
    getHighestUnlockSeq: () => Number(lastVaultStatus?.highestUnlockSeq || 0),
    getVerifiedTagLimit: () => (lastVaultStatus?.activated ? Number(lastVaultStatus.verifiedTagLimit || 0) : null),
    activateOnline,
    generateAirGapRequest,
    importAirGapLicense,
    applyTagLimitUnlock,
    listAppliedTagUnlocks,
    runOfflineHealthCheck,
    handleIncomingPeerSync,
    runPeerSyncCycle,
    close,
  });
}
