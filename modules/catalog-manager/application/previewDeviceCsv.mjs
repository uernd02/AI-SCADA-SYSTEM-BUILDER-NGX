// Application use-case: Validate and preview a device register CSV before saving to catalog.
// STRICTLY APPLICATION LAYER: orchestrates domain functions only — zero infra/transport/Node built-ins.

import { CATALOG_LIMITS } from '../domain/contracts.mjs';
import { CatalogValidationError } from '../domain/errors.mjs';
import { inferProtocolCode } from '../domain/catalogIdentity.mjs';
import { normalizeCatalogCsv } from '../domain/csvParser.mjs';

/**
 * Preview and validate a register CSV payload without writing to the database.
 *
 * @param {{ csvText?: string, protocol?: string, protocolCode?: string, fileName?: string }} input
 */
export function previewDeviceCsv(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CatalogValidationError('CSV preview payload must be a JSON object.');
  }

  const csvText = input.csvText;
  if (typeof csvText !== 'string' || !csvText.trim()) {
    throw new CatalogValidationError('csvText is required to preview a register CSV.', {
      code: 'MISSING_CSV_TEXT',
    });
  }

  const byteSize = new TextEncoder().encode(csvText).length;
  if (byteSize > CATALOG_LIMITS.MAX_CSV_BYTES) {
    throw new CatalogValidationError(
      `CSV payload exceeds maximum allowed size of ${CATALOG_LIMITS.MAX_CSV_BYTES} bytes.`,
      {
        code: 'CSV_TOO_LARGE',
        details: { byteSize, maxBytes: CATALOG_LIMITS.MAX_CSV_BYTES },
      }
    );
  }

  const rawProtocol = input.protocolCode || input.protocol || 'MODBUS_TCP';
  const protocolCode = inferProtocolCode(rawProtocol);
  const fileName =
    typeof input.fileName === 'string' && input.fileName.trim()
      ? input.fileName.trim()
      : 'upload.csv';

  const normalized = normalizeCatalogCsv({
    csvText,
    protocolCode,
    fileName,
  });

  return {
    ok: true,
    fileName: normalized.fileName,
    protocolCode: normalized.protocolCode,
    format: normalized.format,
    isModbus: normalized.isModbus,
    totalPoints: normalized.totalPoints,
    accessSummary: normalized.accessSummary,
    hardwareWritesEnabled: normalized.hardwareWritesEnabled,
    warnings: normalized.warnings,
    headers: normalized.headers,
    samplePoints: normalized.samplePoints,
    truncated: normalized.totalPoints > normalized.samplePoints.length,
  };
}
