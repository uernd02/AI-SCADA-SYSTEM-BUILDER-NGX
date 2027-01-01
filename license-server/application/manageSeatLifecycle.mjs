// Application Use Cases: Seat RMA/Rehost Deactivation, License Revocation,
// License Inspection, and Full Paginated Audit Hash-Chain Verification.

import { AUDIT_GENESIS_HASH } from '../domain/constants.mjs';
import { optionalString, optionalUuid, requireUuid } from '../domain/contracts.mjs';
import { badRequest, notFound } from '../domain/errors.mjs';
import { verifyAuditHashChain } from '../domain/policies.mjs';

export function createSeatLifecycleUseCases({ repository, clock }) {
  async function deactivateSeat({ activationId, reason = 'rma_replaced', note = '', actor = 'admin' }) {
    const cleanActivationId = requireUuid(activationId, 'activationId');
    const validStatus = reason === 'deactivated' || reason === 'rma_replaced' || reason === 'revoked'
      ? reason
      : null;
    if (!validStatus) {
      throw badRequest('INVALID_DEACTIVATION_STATUS', 'reason must be "deactivated", "rma_replaced", or "revoked".');
    }
    const cleanNote = optionalString(note, 'note', 400);
    const nowIso = clock.nowIso();

    return repository.withTransaction(async (tx) => {
      const initialSeat = await tx.getActivationById(cleanActivationId);
      if (!initialSeat) {
        throw notFound('ACTIVATION_NOT_FOUND', `Activation "${cleanActivationId}" does not exist.`);
      }
      // Lock parent license row to serialize against concurrent activate / redeem calls
      await tx.getLicenseByIdForUpdate(initialSeat.licenseId);
      const seat = await tx.getActivationById(cleanActivationId);
      if (!seat || seat.status !== 'active') {
        return { seat: seat || initialSeat, alreadyInactive: true };
      }

      const updated = await tx.updateActivationStatus(
        cleanActivationId,
        validStatus,
        actor,
        cleanNote || validStatus,
        nowIso
      );
      await tx.revokeCertificatesByActivation(cleanActivationId, nowIso);
      await tx.appendAuditLog({
        eventType: validStatus === 'rma_replaced' ? 'SEAT_RMA_DEACTIVATED' : 'SEAT_DEACTIVATED',
        severity: 'warn',
        licenseId: seat.licenseId,
        activationId: seat.activationId,
        actor,
        hwFingerprintHash: seat.hwFingerprintHash,
        details: { seatNumber: seat.seatNumber, seatRole: seat.seatRole, reason: validStatus, note: cleanNote },
        createdAt: nowIso,
      });
      return { seat: updated, alreadyInactive: false };
    });
  }

  async function revokeLicense({ licenseId, reason = '', actor = 'admin' }) {
    const cleanLicenseId = requireUuid(licenseId, 'licenseId');
    const cleanReason = optionalString(reason, 'reason', 500, 'Admin revocation');
    const nowIso = clock.nowIso();

    return repository.withTransaction(async (tx) => {
      const license = await tx.getLicenseByIdForUpdate(cleanLicenseId);
      if (!license) {
        throw notFound('LICENSE_NOT_FOUND', `License "${cleanLicenseId}" does not exist.`);
      }
      const updated = await tx.updateLicenseStatus(cleanLicenseId, 'revoked', cleanReason, nowIso);
      await tx.revokeCertificatesByLicense(cleanLicenseId, nowIso);
      const activeSeats = await tx.listActiveActivations(cleanLicenseId);
      for (const seat of activeSeats) {
        await tx.updateActivationStatus(seat.activationId, 'revoked', actor, cleanReason, nowIso);
      }
      await tx.appendAuditLog({
        eventType: 'LICENSE_REVOKED',
        severity: 'critical',
        licenseId: cleanLicenseId,
        projectId: license.projectId,
        actor,
        details: { reason: cleanReason, revokedSeats: activeSeats.length },
        createdAt: nowIso,
      });
      const { keyHash: _omitted, ...safeLicense } = updated;
      return safeLicense;
    });
  }

  async function getLicenseDetails(licenseId) {
    const cleanLicenseId = requireUuid(licenseId, 'licenseId');
    const license = await repository.getLicenseById(cleanLicenseId);
    if (!license) {
      throw notFound('LICENSE_NOT_FOUND', `License "${cleanLicenseId}" does not exist.`);
    }
    const [activations, unlocks] = await Promise.all([
      repository.listActivationsByLicense(cleanLicenseId),
      repository.listTagUnlocksByLicense(cleanLicenseId),
    ]);
    const { keyHash: _omitted, ...safeLicense } = license;
    const safeUnlocks = unlocks.map(({ unlockKeyHash: _h, ...u }) => u);
    const activeSeatsCount = activations.filter((a) => a.status === 'active').length;
    return {
      license: safeLicense,
      seatsSummary: {
        maxSeats: license.maxSeats,
        activeSeats: activeSeatsCount,
        remainingSeats: Math.max(0, license.maxSeats - activeSeatsCount),
      },
      activations,
      tagUnlocks: safeUnlocks,
    };
  }

  async function listLicenses(filter = {}) {
    const customerId = optionalUuid(filter.customerId, 'customerId');
    const projectId = filter.projectId ? optionalString(filter.projectId, 'projectId', 128) : null;
    const rows = await repository.listLicenses({ customerId, projectId });
    return rows.map(({ keyHash: _omitted, ...safe }) => safe);
  }

  /**
   * Paginate across ALL audit log rows (never blind beyond 2,000 rows!) to verify full hash chain.
   */
  async function verifyAuditIntegrity({ batchSize = 1000 } = {}) {
    const safeBatch = Math.min(Math.max(Number(batchSize) || 1000, 100), 5000);
    let cursorLogId = 0;
    let prevHash = AUDIT_GENESIS_HASH;
    let totalChecked = 0;

    while (true) {
      const rows = await repository.listAuditLogsAfter(cursorLogId, safeBatch);
      if (rows.length === 0) break;
      const res = verifyAuditHashChain(rows, prevHash);
      if (!res.ok) {
        return {
          ...res,
          totalChecked: totalChecked + res.brokenAtIndex,
        };
      }
      totalChecked += rows.length;
      prevHash = res.headHash;
      cursorLogId = rows[rows.length - 1].logId;
      if (rows.length < safeBatch) break;
    }

    return {
      ok: true,
      verifiedCount: totalChecked,
      totalChecked,
      headHash: prevHash,
    };
  }

  return Object.freeze({
    deactivateSeat,
    revokeLicense,
    getLicenseDetails,
    listLicenses,
    verifyAuditIntegrity,
  });
}
