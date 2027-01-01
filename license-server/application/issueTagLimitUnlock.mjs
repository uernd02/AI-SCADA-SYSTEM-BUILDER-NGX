// Application Use Case: Issue Hybrid-PQC Signed Tag Limit Quota Unlock Key (e.g. 340 -> +20 -> 360).
// - NEVER bumps license.currentTagLimit or any seat's effectiveTagLimit prior to redemption!
//   (Closes quota bypass where unredeemed or single_seat unlocks leaked via /activate.)
// - Monotonic unlock_seq prevents replay & blind double-addition
// - Issues both an online PIN (`NGX-TAG-...`) and an offline Triple-Hybrid PQC opaque token.

import { randomUUID } from 'node:crypto';

import { DOMAIN_SEPARATORS, LIMITS } from '../domain/constants.mjs';
import { validateIssueTagUnlockInput } from '../domain/contracts.mjs';
import { badRequest, notFound } from '../domain/errors.mjs';
import { assertLicenseEligible, buildTagUnlockGrantPayload } from '../domain/policies.mjs';
import {
  encodeOpaqueQuotaToken,
  generateFormattedPinKey,
  hashPinKey,
  sha3_256Hex,
} from '../domain/pqcCrypto.mjs';

export function createIssueTagLimitUnlockUseCase({ repository, keyVault, clock }) {
  return async function issueTagLimitUnlock(rawInput, actor = 'admin') {
    const input = validateIssueTagUnlockInput(rawInput);
    const nowIso = clock.nowIso();
    const { rawKey: unlockPinKey, keyPrefix: unlockKeyPrefix } = generateFormattedPinKey('NGX-TAG');
    const unlockKeyHash = hashPinKey(unlockPinKey, keyVault.getKeyHashingPepper());
    const activePubBundle = await keyVault.getActiveKeyPublicBundle();

    return repository.withTransaction(async (tx) => {
      const license = await tx.getLicenseByIdForUpdate(input.licenseId);
      if (!license) {
        throw notFound('LICENSE_NOT_FOUND', `License "${input.licenseId}" does not exist.`);
      }
      assertLicenseEligible(license, nowIso);

      const existingUnlocks = await tx.listTagUnlocksByLicense(license.licenseId);
      const nonRevokedUnlocks = existingUnlocks.filter((u) => u.status !== 'revoked');

      let previousTagLimit = license.currentTagLimit;
      if (input.scope === 'single_seat') {
        const seat = await tx.getActivationById(input.targetActivationId);
        if (!seat || seat.licenseId !== license.licenseId || seat.status !== 'active') {
          throw badRequest(
            'INVALID_TARGET_ACTIVATION',
            'targetActivationId must reference an active seat belonging to this license.'
          );
        }
        previousTagLimit = seat.effectiveTagLimit;
        for (const u of nonRevokedUnlocks) {
          if (u.scope === 'license_all_seats' || u.targetActivationId === seat.activationId) {
            if (u.newTagLimit > previousTagLimit) previousTagLimit = u.newTagLimit;
          }
        }
      } else {
        for (const u of nonRevokedUnlocks) {
          if (u.scope === 'license_all_seats' && u.newTagLimit > previousTagLimit) {
            previousTagLimit = u.newTagLimit;
          }
        }
      }

      const newTagLimit = previousTagLimit + input.deltaTags;
      if (newTagLimit > LIMITS.MAX_TAG_LIMIT) {
        throw badRequest(
          'TAG_LIMIT_CAP_EXCEEDED',
          `Resulting tag limit (${newTagLimit}) exceeds maximum allowed (${LIMITS.MAX_TAG_LIMIT}).`
        );
      }

      const unlockSeq = license.currentUnlockSeq + 1;
      const unlockId = randomUUID();
      const grantId = `tq_${unlockId.replace(/-/g, '').slice(0, 20)}`;

      const signedPayload = buildTagUnlockGrantPayload({
        unlockId,
        grantId,
        license,
        unlockSeq,
        previousTagLimit,
        deltaTags: input.deltaTags,
        newTagLimit,
        scope: input.scope,
        targetActivationId: input.targetActivationId,
        poNumber: input.poNumber,
        note: input.note,
        issuedBy: input.issuedBy || actor,
        issuedAt: nowIso,
        expiresAt: input.expiresAt,
        signingKeyId: activePubBundle.keyId,
      });

      const signatures = await keyVault.signPayload(
        DOMAIN_SEPARATORS.TAG_UNLOCK,
        signedPayload,
        activePubBundle.keyId
      );

      const offlineQuotaToken = encodeOpaqueQuotaToken({
        payload: signedPayload,
        signatures,
      });
      const opaqueTokenHash = sha3_256Hex(offlineQuotaToken);

      const unlockRecord = await tx.insertTagUnlock({
        unlockId,
        grantId,
        licenseId: license.licenseId,
        projectId: license.projectId,
        unlockSeq,
        unlockKeyPrefix,
        unlockKeyHash,
        scope: input.scope,
        targetActivationId: input.targetActivationId,
        previousTagLimit,
        deltaTags: input.deltaTags,
        newTagLimit,
        signingKeyId: activePubBundle.keyId,
        signedPayload,
        signatures,
        opaqueTokenHash,
        poNumber: input.poNumber,
        note: input.note,
        status: 'issued',
        issuedBy: input.issuedBy || actor,
        issuedAt: nowIso,
        expiresAt: input.expiresAt,
      });

      // Advance ONLY the issuance sequence counter (current_tag_limit stays unchanged until redeemed!)
      await tx.updateLicenseQuota(license.licenseId, license.currentTagLimit, unlockSeq);

      await tx.appendAuditLog({
        eventType: 'TAG_LIMIT_UNLOCK_ISSUED',
        severity: 'info',
        licenseId: license.licenseId,
        unlockId: unlockRecord.unlockId,
        projectId: license.projectId,
        actor: input.issuedBy || actor,
        details: {
          grantId,
          unlockKeyPrefix,
          unlockSeq,
          scope: input.scope,
          targetActivationId: input.targetActivationId,
          previousTagLimit,
          deltaTags: input.deltaTags,
          newTagLimit,
          poNumber: input.poNumber,
        },
        createdAt: nowIso,
      });

      const { unlockKeyHash: _omitted, ...safeRecord } = unlockRecord;
      return {
        unlock: safeRecord,
        unlockPinKey,
        offlineQuotaToken,
        warning: 'Store the Unlock PIN / Offline Quota Token securely. Raw PIN is never retrievable again from DB.',
      };
    });
  };
}
