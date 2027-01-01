// Application Use Case: Atomic Online & Air-Gapped Offline Device Activation.
// - Never loses denial audit logs on transaction rollback (persists denials in committed audit tx)
// - Enforces `SELECT ... FOR UPDATE` row-level seat lock + anti-drift-walk origin HW anchoring
// - Validates client KEM keys BEFORE transaction (zero 500s / zero wasted DB writes)
// - Revokes previous certs on hardware drift + binds seat-level effectiveTagLimit (no unredeemed leak).

import { randomUUID } from 'node:crypto';

import {
  AIRGAP_REQ_SCHEMA,
  DOMAIN_SEPARATORS,
} from '../domain/constants.mjs';
import {
  assertNoPrototypePollution,
  validateActivateDeviceInput,
} from '../domain/contracts.mjs';
import { badRequest, forbidden } from '../domain/errors.mjs';
import { buildHardwareProfile } from '../domain/hardwareFingerprint.mjs';
import {
  assertLicenseEligible,
  buildActivationCertificatePayload,
  resolveSeatAllocation,
} from '../domain/policies.mjs';
import {
  canonicalizeJson,
  hashPinKey,
  sealHybridKemEnvelope,
  sha3_256Hex,
  validateFormattedPinKey,
  validateRecipientKemPublicKeys,
} from '../domain/pqcCrypto.mjs';

export function createActivateDeviceUseCases({ repository, keyVault, clock }) {
  async function persistAuditSafely(auditEntry) {
    await repository.withTransaction(async (tx) => {
      await tx.appendAuditLog(auditEntry);
    });
  }

  async function executeActivation(rawInput, { activationMode = 'online', ipAddress = '', ispOrg = '', actor = 'client' } = {}) {
    const input = validateActivateDeviceInput(rawInput);
    const nowIso = clock.nowIso();

    // Validate client KEM keys BEFORE starting DB transaction so malformed PEM returns clean 400
    if (input.clientKemPublicKeys) {
      validateRecipientKemPublicKeys(input.clientKemPublicKeys);
    }

    const pinCheck = validateFormattedPinKey(input.licenseKey, 'NGX-LIC');
    if (!pinCheck.ok) {
      await persistAuditSafely({
        eventType: 'ACTIVATE_DENIED_MALFORMED_KEY',
        severity: 'warn',
        projectId: input.projectId,
        actor,
        ipAddress,
        ispOrg,
        details: { reason: pinCheck.reason, activationMode },
        createdAt: nowIso,
      });
      throw forbidden('INVALID_LICENSE_KEY', 'Install license key is invalid.');
    }

    const hwProfile = buildHardwareProfile(input.hardware, keyVault.getHardwareFingerprintPepper());
    const keyHash = hashPinKey(pinCheck.normalized, keyVault.getKeyHashingPepper());
    const activePubBundle = await keyVault.getActiveKeyPublicBundle();

    const txOutcome = await repository.withTransaction(async (tx) => {
      const license = await tx.getLicenseByKeyHashForUpdate(keyHash);
      if (!license) {
        return {
          denied: true,
          error: forbidden('INVALID_LICENSE_KEY', 'Install license key is invalid.'),
          auditEntry: {
            eventType: 'ACTIVATE_DENIED_UNKNOWN_KEY',
            severity: 'warn',
            projectId: input.projectId,
            actor,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { keyPrefix: pinCheck.keyPrefix, activationMode },
            createdAt: nowIso,
          },
        };
      }

      if (license.projectId !== input.projectId) {
        return {
          denied: true,
          error: forbidden(
            'PROJECT_MISMATCH',
            'This install license key was issued for a different SCADA project.'
          ),
          auditEntry: {
            eventType: 'ACTIVATE_DENIED_PROJECT_MISMATCH',
            severity: 'critical',
            licenseId: license.licenseId,
            projectId: input.projectId,
            actor,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { expectedProjectId: license.projectId, providedProjectId: input.projectId },
            createdAt: nowIso,
          },
        };
      }

      if (activationMode === 'airgap_offline' && !license.allowAirgapActivation) {
        return {
          denied: true,
          error: forbidden(
            'AIRGAP_ACTIVATION_DISABLED',
            'Air-gapped offline activation is disabled for this license.'
          ),
          auditEntry: {
            eventType: 'ACTIVATE_DENIED_AIRGAP_DISABLED',
            severity: 'warn',
            licenseId: license.licenseId,
            projectId: license.projectId,
            actor,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: {},
            createdAt: nowIso,
          },
        };
      }

      try {
        assertLicenseEligible(license, nowIso);
      } catch (err) {
        return {
          denied: true,
          error: err,
          auditEntry: {
            eventType: 'ACTIVATE_DENIED_INELIGIBLE',
            severity: 'warn',
            licenseId: license.licenseId,
            projectId: license.projectId,
            actor,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { code: err.code, status: license.status, expiresAt: license.expiresAt },
            createdAt: nowIso,
          },
        };
      }

      const activeSeats = await tx.listActiveActivations(license.licenseId);

      let decision;
      try {
        decision = resolveSeatAllocation({
          license,
          activeSeats,
          incomingHwProfile: hwProfile,
          requestedSeatRole: input.requestedSeatRole,
        });
      } catch (err) {
        return {
          denied: true,
          error: err,
          auditEntry: {
            eventType: err.code === 'SEAT_LIMIT_EXCEEDED'
              ? 'ACTIVATE_DENIED_SEAT_LIMIT'
              : (err.code === 'HARDWARE_DRIFT_LIMIT_EXCEEDED'
                ? 'ACTIVATE_DENIED_HW_DRIFT_CAP'
                : 'ACTIVATE_DENIED_POLICY'),
            severity: err.code === 'SEAT_LIMIT_EXCEEDED' || err.code === 'HARDWARE_DRIFT_LIMIT_EXCEEDED'
              ? 'critical'
              : 'warn',
            licenseId: license.licenseId,
            projectId: license.projectId,
            actor,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: {
              code: err.code,
              maxSeats: license.maxSeats,
              activeSeats: activeSeats.length,
              machineHostname: input.machineHostname,
              isVm: hwProfile.isVm,
            },
            createdAt: nowIso,
          },
        };
      }

      let activation;
      let eventType = 'ACTIVATE_SEAT_ALLOCATED';
      let severity = 'info';

      if (decision.action === 'allocate_new_seat') {
        const allUnlocks = await tx.listTagUnlocksByLicense(license.licenseId);
        let redeemedLicenseWideSeq = 0;
        for (const u of allUnlocks) {
          if (
            u.scope === 'license_all_seats' &&
            (u.status === 'partially_applied' || u.status === 'applied') &&
            u.unlockSeq > redeemedLicenseWideSeq
          ) {
            redeemedLicenseWideSeq = u.unlockSeq;
          }
        }
        activation = await tx.insertActivation({
          licenseId: license.licenseId,
          seatNumber: decision.seatNumber,
          seatRole: decision.seatRole,
          activationMode,
          hwFingerprintHash: hwProfile.fingerprintHash,
          hwSignals: hwProfile.signals,
          originHwSignals: hwProfile.signals,
          driftReactivationCount: 0,
          effectiveTagLimit: license.currentTagLimit,
          effectiveUnlockSeq: redeemedLicenseWideSeq,
          machineHostname: input.machineHostname,
          osInfo: input.osInfo,
          isVm: hwProfile.isVm,
          firstIp: ipAddress,
          lastIp: ipAddress,
          ispOrg,
          lastHwMatchScore: 100,
          certVersion: 1,
          activatedAt: nowIso,
        });
      } else {
        if (decision.hwDriftDetected) {
          // Revoke prior certificates when hardware fingerprint changes on drift
          await tx.revokeCertificatesByActivation(decision.existingSeat.activationId, nowIso);
        }
        activation = await tx.updateActivationOnReactivate(decision.existingSeat.activationId, {
          hwFingerprintHash: hwProfile.fingerprintHash,
          hwSignals: hwProfile.signals,
          hwDriftDetected: decision.hwDriftDetected,
          machineHostname: input.machineHostname,
          osInfo: input.osInfo,
          lastIp: ipAddress,
          ispOrg,
          lastHwMatchScore: decision.matchScore,
          nowIso,
        });
        if (decision.hwDriftDetected) {
          eventType = 'ACTIVATE_REACTIVATED_HW_DRIFT';
          severity = 'warn';
        } else {
          eventType = 'ACTIVATE_REACTIVATED_IDEMPOTENT';
        }
      }

      const certId = randomUUID();
      const certPayload = buildActivationCertificatePayload({
        certId,
        certVersion: activation.certVersion,
        license,
        activation,
        signingKeyId: activePubBundle.keyId,
        issuedAt: nowIso,
        nonce: input.nonce,
        localHostAnchor: hwProfile.localHostAnchor,
      });

      const signatures = await keyVault.signPayload(
        DOMAIN_SEPARATORS.LICENSE_CERT,
        certPayload,
        activePubBundle.keyId
      );
      const certSha3 = sha3_256Hex(canonicalizeJson({ payload: certPayload, signatures }));

      await tx.insertIssuedCertificate({
        certId,
        licenseId: license.licenseId,
        activationId: activation.activationId,
        certVersion: activation.certVersion,
        effectiveTagLimit: activation.effectiveTagLimit,
        effectiveUnlockSeq: activation.effectiveUnlockSeq,
        signingKeyId: activePubBundle.keyId,
        certPayload,
        signatures,
        certSha3_256: certSha3,
        leaseExpiresAt: license.expiresAt || null,
        issuedAt: nowIso,
      });

      await tx.appendAuditLog({
        eventType,
        severity,
        licenseId: license.licenseId,
        activationId: activation.activationId,
        projectId: license.projectId,
        actor,
        ipAddress,
        ispOrg,
        hwFingerprintHash: hwProfile.fingerprintHash,
        details: {
          seatNumber: activation.seatNumber,
          seatRole: activation.seatRole,
          certVersion: activation.certVersion,
          effectiveTagLimit: activation.effectiveTagLimit,
          activationMode,
          matchScore: decision.matchScore,
          originScore: decision.originScore ?? 100,
          hwDriftDetails: decision.driftDetails || null,
        },
        createdAt: nowIso,
      });

      const certificate = {
        format: 'ngxlic.v2',
        payload: certPayload,
        signatures,
        certSha3_256: certSha3,
      };

      const sealedEnvelope = input.clientKemPublicKeys
        ? sealHybridKemEnvelope(
            certificate,
            input.clientKemPublicKeys,
            `ngxlic:${license.projectId}:${activation.seatNumber}`
          )
        : null;

      return {
        denied: false,
        result: {
          approved: true,
          activationAction: decision.action,
          hwDriftDetected: decision.hwDriftDetected,
          hwMatchScore: decision.matchScore,
          seat: {
            activationId: activation.activationId,
            seatNumber: activation.seatNumber,
            seatRole: activation.seatRole,
            maxSeats: license.maxSeats,
            redundancyMode: license.redundancyMode,
            certVersion: activation.certVersion,
            effectiveTagLimit: activation.effectiveTagLimit,
          },
          certificate,
          ...(sealedEnvelope ? { sealedEnvelope } : {}),
        },
      };
    });

    if (txOutcome.denied) {
      await persistAuditSafely(txOutcome.auditEntry);
      throw txOutcome.error;
    }

    return txOutcome.result;
  }

  async function activateFromAirGapRequest(rawReq, meta = {}) {
    assertNoPrototypePollution(rawReq, 'airgapRequest');
    if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
      throw badRequest('INVALID_AIRGAP_REQ', 'Air-gap activation request must be a JSON object.');
    }

    let reqPayload = rawReq;
    if (rawReq.envelope && rawReq.envelope.header) {
      reqPayload = await keyVault.openEnvelope(rawReq.envelope);
      if (!reqPayload || typeof reqPayload !== 'object' || Array.isArray(reqPayload)) {
        throw badRequest('INVALID_AIRGAP_REQ', 'Decrypted air-gap request must be a JSON object.');
      }
      assertNoPrototypePollution(reqPayload, 'decryptedAirgapRequest');
    }

    if (reqPayload.schema !== AIRGAP_REQ_SCHEMA) {
      throw badRequest(
        'INVALID_AIRGAP_SCHEMA',
        `Expected air-gap request schema "${AIRGAP_REQ_SCHEMA}".`
      );
    }

    return executeActivation(reqPayload, {
      activationMode: 'airgap_offline',
      ipAddress: meta.ipAddress || '',
      ispOrg: meta.ispOrg || '',
      actor: meta.actor || 'airgap-portal',
    });
  }

  return Object.freeze({
    activateOnline: (rawInput, meta = {}) =>
      executeActivation(rawInput, { ...meta, activationMode: 'online' }),
    activateAirGap: activateFromAirGapRequest,
  });
}
