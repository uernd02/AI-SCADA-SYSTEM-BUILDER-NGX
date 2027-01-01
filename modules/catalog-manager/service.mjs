// Composition root for the MERGE AI SCADA Catalog Manager clean-layer module.
// Wires infrastructure adapters -> ports -> application use-cases -> HTTP transport.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAddDeviceCatalogUseCase } from './application/addDeviceCatalog.mjs';
import { previewDeviceCsv } from './application/previewDeviceCsv.mjs';
import { createSqliteCatalogRepository } from './infrastructure/sqliteCatalogRepository.mjs';
import { assertAuditPort } from './ports/auditPort.mjs';
import { assertCatalogRepositoryPort } from './ports/catalogRepositoryPort.mjs';
import { createCatalogManagerHttpHandler } from './transport/http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'))
);

function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function createAuditPortAdapter(onAudit) {
  return assertAuditPort({
    record(event) {
      if (typeof onAudit === 'function') {
        return onAudit(event);
      }
      return undefined;
    },
  });
}

/**
 * Instantiate the Catalog Manager clean-layer module.
 *
 * @param {{
 *   getCatalogDb: () => import('node:sqlite').DatabaseSync,
 *   onAudit?: ((event: { actor: string, action: string, target: string, detail: string, meta?: unknown }) => unknown) | null,
 *   requireAuth?: ((req: any, res: any) => any) | null,
 * }} options
 */
export function createCatalogManagerModule({
  getCatalogDb,
  onAudit = null,
  requireAuth = null,
} = {}) {
  const catalogRepo = assertCatalogRepositoryPort(
    createSqliteCatalogRepository({ getCatalogDb })
  );
  const auditPort = createAuditPortAdapter(onAudit);

  const getOptions = () => catalogRepo.getReferenceOptions();
  const addDeviceCatalog = createAddDeviceCatalogUseCase({
    catalogRepo,
    auditPort,
    hashText: sha256Hex,
  });

  const useCases = Object.freeze({
    getOptions,
    previewDeviceCsv,
    addDeviceCatalog,
  });

  const handleHttp = createCatalogManagerHttpHandler({
    useCases,
    requireAuth,
  });

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    handleHttp,
    useCases,
  };
}
