// Protocol Installer Module — Composition Root (Clean Hexagonal Wiring)
// Wires infrastructure adapters -> application use-cases -> thin HTTP transport.

import { assertAuditPort } from './ports/auditPort.mjs';
import { createNgxDriverVerifierAdapter } from './infrastructure/ngxDriverVerifierAdapter.mjs';
import { createSqliteProtocolStorageAdapter } from './infrastructure/sqliteProtocolStorageAdapter.mjs';
import { createPreviewProtocolInstaller } from './application/previewProtocolInstaller.mjs';
import { createInstallProtocolPackage } from './application/installProtocolPackage.mjs';
import { createProtocolInstallerHttpHandler } from './transport/http.mjs';

function buildAuditPort(onAudit) {
  if (typeof onAudit === 'function') {
    return assertAuditPort({
      record(event) {
        const action = event?.action || 'PROTOCOL_PACKAGE_INSTALLED';
        const detail = JSON.stringify(event || {});
        return onAudit(action, detail, event);
      },
    });
  }
  if (onAudit && typeof onAudit === 'object') {
    return assertAuditPort(onAudit);
  }
  return assertAuditPort({
    record() {},
  });
}

/**
 * Compose the Protocol Installer Clean-Layer module.
 *
 * @param {{
 *   getCatalogDb: () => any,
 *   packagesDir: string,
 *   onReloadProtocols?: (() => Promise<any> | any) | null,
 *   onAudit?: Function | { record: Function } | null,
 *   requireAuth?: Function | null,
 *   allowedOrigins?: string[] | Set<string> | null
 * }} options
 */
export function createProtocolInstallerModule({
  getCatalogDb,
  packagesDir,
  onReloadProtocols = null,
  onAudit = null,
  requireAuth = null,
  allowedOrigins = null,
} = {}) {
  const verifierPort = createNgxDriverVerifierAdapter();
  const storagePort = createSqliteProtocolStorageAdapter({
    getCatalogDb,
    packagesDir,
    onReloadProtocols,
  });
  const auditPort = buildAuditPort(onAudit);

  const previewProtocolInstaller = createPreviewProtocolInstaller({
    verifierPort,
    storagePort,
  });
  const installProtocolPackage = createInstallProtocolPackage({
    verifierPort,
    storagePort,
    auditPort,
  });

  const handleHttp = createProtocolInstallerHttpHandler({
    previewProtocolInstaller,
    installProtocolPackage,
    requireAuth,
    allowedOrigins,
  });

  return {
    id: 'protocol-installer',
    handleHttp,
    useCases: {
      previewProtocolInstaller,
      installProtocolPackage,
    },
  };
}
