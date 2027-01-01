// Application Use Case: Issue Installment License Key (Single PC or Redundant Primary+Standby Multi-PC).
// Raw license key is returned ONCE to the issuing admin and NEVER persisted in plaintext in DB.

import { validateIssueInstallLicenseInput } from '../domain/contracts.mjs';
import { forbidden, notFound } from '../domain/errors.mjs';
import { generateFormattedPinKey, hashPinKey } from '../domain/pqcCrypto.mjs';

export function createIssueInstallLicenseUseCase({ repository, keyVault, clock }) {
  return async function issueInstallLicense(rawInput, actor = 'admin') {
    const input = validateIssueInstallLicenseInput(rawInput);
    const nowIso = clock.nowIso();
    const { rawKey, keyPrefix } = generateFormattedPinKey('NGX-LIC');
    const keyHash = hashPinKey(rawKey, keyVault.getKeyHashingPepper());

    const license = await repository.withTransaction(async (tx) => {
      const customer = await tx.getCustomerById(input.customerId);
      if (!customer) {
        throw notFound('CUSTOMER_NOT_FOUND', `Customer "${input.customerId}" does not exist.`);
      }
      if (customer.status !== 'active') {
        throw forbidden('CUSTOMER_NOT_ACTIVE', `Customer status is "${customer.status}".`);
      }

      const project = await tx.getProjectById(input.projectId);
      if (!project) {
        throw notFound('PROJECT_NOT_FOUND', `Project "${input.projectId}" does not exist.`);
      }
      if (project.customerId !== customer.customerId) {
        throw forbidden(
          'PROJECT_CUSTOMER_MISMATCH',
          `Project "${input.projectId}" does not belong to customer "${input.customerId}".`
        );
      }

      const created = await tx.createInstallLicense({
        customerId: customer.customerId,
        projectId: project.projectId,
        keyPrefix,
        keyHash,
        licenseType: input.licenseType,
        redundancyMode: input.redundancyMode,
        maxSeats: input.maxSeats,
        baseTagLimit: input.baseTagLimit,
        currentTagLimit: input.baseTagLimit,
        currentUnlockSeq: 0,
        allowedFeatures: input.allowedFeatures,
        allowOfflineForever: input.allowOfflineForever,
        allowAirgapActivation: input.allowAirgapActivation,
        allowVm: input.allowVm,
        requireHeartbeat: input.requireHeartbeat,
        heartbeatGraceDays: input.heartbeatGraceDays,
        status: 'active',
        poNumber: input.poNumber,
        notes: input.notes,
        issuedBy: input.issuedBy || actor,
        issuedAt: nowIso,
        expiresAt: input.expiresAt,
      });

      await tx.appendAuditLog({
        eventType: 'INSTALL_LICENSE_ISSUED',
        severity: 'info',
        licenseId: created.licenseId,
        projectId: created.projectId,
        actor: input.issuedBy || actor,
        details: {
          keyPrefix: created.keyPrefix,
          licenseType: created.licenseType,
          redundancyMode: created.redundancyMode,
          maxSeats: created.maxSeats,
          baseTagLimit: created.baseTagLimit,
          allowOfflineForever: created.allowOfflineForever,
          poNumber: created.poNumber,
        },
        createdAt: nowIso,
      });

      return created;
    });

    // Safe public representation (never leaks keyHash); raw licenseKey returned ONCE on creation
    const { keyHash: _omitted, ...safeLicense } = license;
    return {
      license: safeLicense,
      licenseKey: rawKey,
      warning: 'Store this Install License Key securely now. It will NEVER be retrievable again from the database.',
    };
  };
}
