// Clean Composition Root for Mother System Enterprise License Manager (`modules/license-manager/`).
// Wires Domain + Ports + Adapters + Application Service + Hardened HTTP Transport.

import { createLicenseManagerRepository } from './adapters/configRepository.mjs';
import { createHardenedInstallerAdapter } from './adapters/hardenedInstallerAdapter.mjs';
import { createHttpLicenseAuthorityClient } from './adapters/httpLicenseAuthorityClient.mjs';
import { createLicenseManagerService } from './application/licenseManagerService.mjs';
import { createLicenseManagerHttpHandler } from './transport/http.mjs';

export function createLicenseManagerModule({
  dataDir,
  getProjectMeta,
  listLocalProjects = null,
  exportRunnableZip,
  resolveBuilderSession = null,
  env = process.env,
  onAudit = null,
  licenseClientOverride = null,
  hardenedInstallerOverride = null,
} = {}) {
  const repository = createLicenseManagerRepository({ dataDir });
  const hardenedInstaller = hardenedInstallerOverride || createHardenedInstallerAdapter({ dataDir });

  // Late-bound getter so the HTTP client always reads the latest saved/env connection config
  let serviceRef = null;
  const licenseClient =
    licenseClientOverride ||
    createHttpLicenseAuthorityClient({
      getConnectionConfig: () => serviceRef.resolveEffectiveConnectionConfig(),
    });

  const service = createLicenseManagerService({
    repository,
    licenseClient,
    hardenedInstaller,
    getProjectMeta,
    listLocalProjects,
    exportRunnableZip,
    env,
    onAudit,
  });
  serviceRef = service;

  const handleHttp = createLicenseManagerHttpHandler({
    service,
    resolveBuilderSession,
  });

  return Object.freeze({
    service,
    repository,
    handleHttp,
    close: () => repository.close(),
  });
}
