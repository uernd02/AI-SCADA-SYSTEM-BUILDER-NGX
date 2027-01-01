// Application Use Case: Redeem Tag Limit Unlock Key (Online / Sync) on Primary or Standby PC.
// - Persists all denial audit logs in dedicated committed tx (never rolled back!)
// - Updates ONLY the redeeming seat's effective_tag_limit (and license.current_tag_limit ONLY for
//   redeemed license_all_seats unlocks, so single_seat upgrades NEVER leak to other seats!).
// - Enforces one-time redemption per device activation (409 ALREADY_USED with actor & timestamp).

import { randomUUID } from 'node:crypto';

import { DOMAIN_SEPARATORS, LIMITS } from '../domain/constants.mjs';
import { validateRedeemTagUnlockInput } from '../domain/contracts.mjs';
import { conflict, forbidden } from '../domain/errors.mjs';
import { buildHardwareProfile, scoreHardwareMatch } from '../domain/hardwareFingerprint.mjs';
import {
  assertLicenseEligible,
  buildActivationCertificatePayload,
} from '../domain/policies.mjs';
import {
  canonicalizeJson,
  hashPinKey,
  sha3_256Hex,
  validateFormattedPinKey,
} from '../domain/pqcCrypto.mjs';

export function createRedeemTagLimitUnlockUseCase({ repository, keyVault, clock }) {
  async function persistAuditSafely(auditEntry) {
    await repository.withTransaction(async (tx) => {
      await tx.appendAuditLog(auditEntry);
    });
  }

  return async function redeemTagLimitUnlock(rawInput, { ipAddress = '', ispOrg = '' } = {}) {
    const input = validateRedeemTagUnlockInput(rawInput);
    const nowIso = clock.nowIso();

    const pinCheck = validateFormattedPinKey(input.unlockKey, 'NGX-TAG');
    if (!pinCheck.ok) {
      await persistAuditSafely({
        eventType: 'TAG_UNLOCK_DENIED_MALFORMED_KEY',
        severity: 'warn',
        projectId: input.projectId,
        activationId: input.activationId,
        actor: input.redeemedBy,
        ipAddress,
        ispOrg,
        details: { reason: pinCheck.reason },
        createdAt: nowIso,
      });
      throw forbidden('INVALID_UNLOCK_KEY', 'Tag limit unlock key is invalid.');
    }

    const hwProfile = buildHardwareProfile(input.hardware, keyVault.getHardwareFingerprintPepper());
    const unlockKeyHash = hashPinKey(pinCheck.normalized, keyVault.getKeyHashingPepper());
    const activePubBundle = await keyVault.getActiveKeyPublicBundle();

    const txOutcome = await repository.withTransaction(async (tx) => {
      const unlock = await tx.getTagUnlockByKeyHash(unlockKeyHash);
      if (!unlock) {
        return {
          denied: true,
          error: forbidden('INVALID_UNLOCK_KEY', 'Tag limit unlock key is invalid.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_UNKNOWN_KEY',
            severity: 'warn',
            projectId: input.projectId,
            activationId: input.activationId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { unlockKeyPrefix: pinCheck.keyPrefix },
            createdAt: nowIso,
          },
        };
      }

      if (unlock.status === 'revoked') {
        return {
          denied: true,
          error: forbidden('UNLOCK_KEY_REVOKED', 'This tag limit unlock key has been revoked.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_REVOKED',
            severity: 'warn',
            licenseId: unlock.licenseId,
            unlockId: unlock.unlockId,
            activationId: input.activationId,
            projectId: input.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { grantId: unlock.grantId },
            createdAt: nowIso,
          },
        };
      }

      if (unlock.expiresAt && Date.parse(nowIso) > Date.parse(unlock.expiresAt)) {
        return {
          denied: true,
          error: forbidden('UNLOCK_KEY_EXPIRED', 'This tag limit unlock key has expired.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_EXPIRED',
            severity: 'warn',
            licenseId: unlock.licenseId,
            unlockId: unlock.unlockId,
            activationId: input.activationId,
            projectId: input.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { grantId: unlock.grantId, expiresAt: unlock.expiresAt },
            createdAt: nowIso,
          },
        };
      }

      if (unlock.projectId !== input.projectId) {
        return {
          denied: true,
          error: forbidden('PROJECT_MISMATCH', 'Tag unlock key was issued for a different project.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_PROJECT_MISMATCH',
            severity: 'critical',
            licenseId: unlock.licenseId,
            unlockId: unlock.unlockId,
            projectId: input.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { expectedProjectId: unlock.projectId, providedProjectId: input.projectId },
            createdAt: nowIso,
          },
        };
      }

      const license = await tx.getLicenseByIdForUpdate(unlock.licenseId);
      try {
        assertLicenseEligible(license, nowIso);
      } catch (err) {
        return {
          denied: true,
          error: err,
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_LICENSE_INELIGIBLE',
            severity: 'warn',
            licenseId: license.licenseId,
            unlockId: unlock.unlockId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { code: err.code },
            createdAt: nowIso,
          },
        };
      }

      const activation = await tx.getActivationById(input.activationId);
      if (!activation || activation.licenseId !== license.licenseId || activation.status !== 'active') {
        return {
          denied: true,
          error: forbidden(
            'INVALID_ACTIVATION_SEAT',
            'Activation seat is not active or does not belong to this license.'
          ),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_INVALID_SEAT',
            severity: 'warn',
            licenseId: license.licenseId,
            unlockId: unlock.unlockId,
            activationId: input.activationId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: {},
            createdAt: nowIso,
          },
        };
      }

      if (!license.allowVm && hwProfile.isVm) {
        return {
          denied: true,
          error: forbidden('VM_NOT_ALLOWED', 'This install license prohibits virtual machine execution.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_VM_NOT_ALLOWED',
            severity: 'warn',
            licenseId: license.licenseId,
            activationId: activation.activationId,
            unlockId: unlock.unlockId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { isVm: true },
            createdAt: nowIso,
          },
        };
      }

      const match = scoreHardwareMatch(activation.hwSignals, hwProfile.signals);
      const originMatch = scoreHardwareMatch(activation.originHwSignals || activation.hwSignals, hwProfile.signals);
      if (
        match.score < LIMITS.HW_FUZZY_MATCH_THRESHOLD ||
        match.droppedAnchors.length > 0 ||
        originMatch.score < LIMITS.HW_ORIGIN_ANCHOR_THRESHOLD ||
        originMatch.droppedAnchors.length > 0
      ) {
        return {
          denied: true,
          error: forbidden('HARDWARE_MISMATCH', 'Calling hardware does not match the licensed seat.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_HARDWARE_MISMATCH',
            severity: 'critical',
            licenseId: license.licenseId,
            activationId: activation.activationId,
            unlockId: unlock.unlockId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: {
              matchScore: match.score,
              droppedAnchors: match.droppedAnchors,
              originMatchScore: originMatch.score,
              originDroppedAnchors: originMatch.droppedAnchors,
              threshold: LIMITS.HW_FUZZY_MATCH_THRESHOLD,
            },
            createdAt: nowIso,
          },
        };
      }

      if (unlock.scope === 'single_seat' && unlock.targetActivationId !== activation.activationId) {
        return {
          denied: true,
          error: forbidden('UNLOCK_SCOPE_MISMATCH', 'This tag unlock key is restricted to a different seat.'),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_SCOPE_MISMATCH',
            severity: 'warn',
            licenseId: license.licenseId,
            activationId: activation.activationId,
            unlockId: unlock.unlockId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { targetActivationId: unlock.targetActivationId },
            createdAt: nowIso,
          },
        };
      }

      const existingRedemptions = await tx.listTagUnlockRedemptions(unlock.unlockId);
      const alreadyOnThisSeat = existingRedemptions.find(
        (r) => r.activationId === activation.activationId
      );
      if (alreadyOnThisSeat) {
        return {
          denied: true,
          error: conflict(
            'ALREADY_USED',
            `Tag unlock grant "${unlock.grantId}" was already applied on this PC.`,
            {
              grantId: unlock.grantId,
              redeemedBy: alreadyOnThisSeat.redeemedBy,
              redeemedAt: alreadyOnThisSeat.redeemedAt,
            }
          ),
          auditEntry: {
            eventType: 'TAG_UNLOCK_DENIED_ALREADY_USED',
            severity: 'warn',
            licenseId: license.licenseId,
            activationId: activation.activationId,
            unlockId: unlock.unlockId,
            projectId: license.projectId,
            actor: input.redeemedBy,
            ipAddress,
            ispOrg,
            hwFingerprintHash: hwProfile.fingerprintHash,
            details: { grantId: unlock.grantId, previousRedeemedBy: alreadyOnThisSeat.redeemedBy },
            createdAt: nowIso,
          },
        };
      }

      const redemption = await tx.insertTagUnlockRedemption({
        unlockId: unlock.unlockId,
        activationId: activation.activationId,
        redeemedBy: input.redeemedBy,
        redeemedIp: ipAddress,
        redeemedAt: nowIso,
      });

      const activeSeats = await tx.listActiveActivations(license.licenseId);
      const totalRedemptions = existingRedemptions.length + 1;
      const nextStatus =
        unlock.scope === 'single_seat' || totalRedemptions >= activeSeats.length
          ? 'applied'
          : 'partially_applied';
      await tx.updateTagUnlockStatus(unlock.unlockId, nextStatus);

      // Update ONLY this redeeming seat's effectiveTagLimit + certVersion
      const updatedActivation = await tx.updateActivationQuotaAndCertVersion(
        activation.activationId,
        unlock.newTagLimit,
        unlock.unlockSeq,
        nowIso
      );

      // For license-wide unlocks ONLY, update license.currentTagLimit upon redemption so future RMA replacements inherit it
      let effectiveLicense = license;
      if (unlock.scope === 'license_all_seats') {
        effectiveLicense = await tx.updateLicenseQuota(
          license.licenseId,
          unlock.newTagLimit,
          unlock.unlockSeq
        );
      }

      const certId = randomUUID();
      const certPayload = buildActivationCertificatePayload({
        certId,
        certVersion: updatedActivation.certVersion,
        license: effectiveLicense,
        activation: updatedActivation,
        signingKeyId: activePubBundle.keyId,
        issuedAt: nowIso,
        localHostAnchor: hwProfile.localHostAnchor,
      });

      const certSignatures = await keyVault.signPayload(
        DOMAIN_SEPARATORS.LICENSE_CERT,
        certPayload,
        activePubBundle.keyId
      );
      const certSha3 = sha3_256Hex(canonicalizeJson({ payload: certPayload, signatures: certSignatures }));

      await tx.insertIssuedCertificate({
        certId,
        licenseId: license.licenseId,
        activationId: updatedActivation.activationId,
        certVersion: updatedActivation.certVersion,
        effectiveTagLimit: updatedActivation.effectiveTagLimit,
        effectiveUnlockSeq: updatedActivation.effectiveUnlockSeq,
        signingKeyId: activePubBundle.keyId,
        certPayload,
        signatures: certSignatures,
        certSha3_256: certSha3,
        leaseExpiresAt: license.expiresAt || null,
        issuedAt: nowIso,
      });

      await tx.appendAuditLog({
        eventType: 'TAG_LIMIT_UNLOCK_REDEEMED',
        severity: 'info',
        licenseId: license.licenseId,
        activationId: updatedActivation.activationId,
        unlockId: unlock.unlockId,
        projectId: license.projectId,
        actor: input.redeemedBy,
        ipAddress,
        ispOrg,
        hwFingerprintHash: hwProfile.fingerprintHash,
        details: {
          grantId: unlock.grantId,
          seatNumber: updatedActivation.seatNumber,
          seatRole: updatedActivation.seatRole,
          scope: unlock.scope,
          previousTagLimit: unlock.previousTagLimit,
          deltaTags: unlock.deltaTags,
          newTagLimit: unlock.newTagLimit,
          unlockStatus: nextStatus,
        },
        createdAt: nowIso,
      });

      return {
        denied: false,
        result: {
          ok: true,
          grantId: unlock.grantId,
          unlockSeq: unlock.unlockSeq,
          previousTagLimit: unlock.previousTagLimit,
          deltaTags: unlock.deltaTags,
          newTagLimit: updatedActivation.effectiveTagLimit,
          redemption,
          signedUnlockGrant: {
            payload: unlock.signedPayload,
            signatures: unlock.signatures,
          },
          updatedCertificate: {
            format: 'ngxlic.v2',
            payload: certPayload,
            signatures: certSignatures,
            certSha3_256: certSha3,
          },
        },
      };
    });

    if (txOutcome.denied) {
      await persistAuditSafely(txOutcome.auditEntry);
      throw txOutcome.error;
    }

    return txOutcome.result;
  };
}
