// Application use-case: Add a custom device (with optional CSV register profile) to the catalog.
// STRICTLY APPLICATION LAYER: orchestrates domain + injected ports only — zero infra/transport/Node built-ins.

import { CATALOG_LIMITS } from '../domain/contracts.mjs';
import { CatalogValidationError } from '../domain/errors.mjs';
import { normalizeDeviceIdentity } from '../domain/catalogIdentity.mjs';
import { normalizeCatalogCsv } from '../domain/csvParser.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';
import { assertCatalogRepositoryPort } from '../ports/catalogRepositoryPort.mjs';

function sanitizeFileName(fileName, fallback = 'user-upload.csv') {
  const raw = typeof fileName === 'string' ? fileName.trim() : '';
  if (!raw) return fallback;
  // Strip path separators to keep only basename safely without node:path
  const base = raw.split(/[\\/]/).pop()?.trim() || '';
  return base.slice(0, CATALOG_LIMITS.MAX_NAME_LEN) || fallback;
}

/**
 * Create the `addDeviceCatalog` use-case bound to repository, audit, and hashing ports.
 *
 * @param {{ catalogRepo: any, auditPort: any, hashText: (text: string) => string }} deps
 */
export function createAddDeviceCatalogUseCase({ catalogRepo, auditPort, hashText }) {
  assertCatalogRepositoryPort(catalogRepo);
  assertAuditPort(auditPort);
  if (typeof hashText !== 'function') {
    throw new TypeError('addDeviceCatalog requires a hashText(text) function.');
  }

  /**
   * @param {Record<string, unknown>} input
   * @param {{ actor?: string }} [context]
   */
  return async function addDeviceCatalog(input, context = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new CatalogValidationError('Device creation payload must be a JSON object.');
    }

    const identity = normalizeDeviceIdentity(input);

    const hasCsv = typeof input.csvText === 'string' && input.csvText.trim().length > 0;
    let csvPlan = null;

    if (hasCsv) {
      const byteSize = new TextEncoder().encode(input.csvText).length;
      if (byteSize > CATALOG_LIMITS.MAX_CSV_BYTES) {
        throw new CatalogValidationError(
          `CSV payload exceeds maximum allowed size of ${CATALOG_LIMITS.MAX_CSV_BYTES} bytes.`,
          {
            code: 'CSV_TOO_LARGE',
            details: { byteSize, maxBytes: CATALOG_LIMITS.MAX_CSV_BYTES },
          }
        );
      }

      const fileName = sanitizeFileName(
        input.fileName,
        `${identity.brandCode.toLowerCase()}-${identity.modelCode.toLowerCase()}.csv`
      );
      const normalized = normalizeCatalogCsv({
        csvText: input.csvText,
        protocolCode: identity.protocolCode,
        fileName,
      });

      csvPlan = {
        ...normalized,
        fileName,
        sourceSha256: String(hashText(input.csvText)),
      };
    }

    const plan = {
      identity,
      csv: csvPlan,
    };

    const persisted = await catalogRepo.saveDeviceWithOptionalCsv(plan);

    const accessSummary = csvPlan
      ? csvPlan.accessSummary
      : { readOnly: 0, writeOnly: 0, readWrite: 0, writableTotal: 0 };

    const created = {
      typeId: persisted.typeId,
      brandId: persisted.brandId,
      modelId: persisted.modelId,
      protocolId: persisted.protocolId,
      interfaceId: persisted.interfaceId,
      supportId: persisted.supportId,
      profileId: persisted.profileId ?? null,
      profileVersion: persisted.profileVersion ?? null,
      pointCount: persisted.pointCount ?? 0,
      accessSummary,
      hardwareWritesEnabled: Boolean(persisted.hardwareWritesEnabled),
    };

    const summary = {
      deviceType: identity.deviceType,
      typeCode: identity.typeCode,
      brand: identity.brand,
      brandCode: identity.brandCode,
      model: identity.model,
      modelCode: identity.modelCode,
      protocol: identity.protocol,
      protocolCode: identity.protocolCode,
      protocolFamily: identity.protocolFamily,
      interfaceName: identity.interfaceName,
      interfaceCode: identity.interfaceCode,
      profileCode: csvPlan ? identity.profileCode : null,
      profileName: csvPlan ? identity.profileName : null,
      fileName: csvPlan ? csvPlan.fileName : null,
      format: csvPlan ? csvPlan.format : null,
      isModbus: csvPlan ? csvPlan.isModbus : null,
      warnings: csvPlan ? csvPlan.warnings : [],
    };

    const actor = String(context?.actor || 'builder').trim() || 'builder';
    const target = `${identity.brand} ${identity.model} (${identity.protocolCode})`;
    const detail = csvPlan
      ? `Added device profile v${created.profileVersion} with ${created.pointCount} points (R:${accessSummary.readOnly}, W:${accessSummary.writeOnly}, R/W:${accessSummary.readWrite}).`
      : 'Added device identity and protocol support without CSV register profile.';

    try {
      await auditPort.record({
        actor,
        action: 'CATALOG_DEVICE_ADDED',
        target,
        detail,
        meta: { created, summary },
      });
    } catch {
      // Never fail a committed catalog write due to a downstream audit hook error.
    }

    return {
      ok: true,
      created,
      summary,
    };
  };
}
