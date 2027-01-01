// Clean Composition Root for MERGE AI SCADA Central License Authority.
// Wires Domain + Ports + Application Use Cases + Adapters + Hardened HTTP Transport.

import { createActivateDeviceUseCases } from './application/activateDevice.mjs';
import { createIssueInstallLicenseUseCase } from './application/issueInstallLicense.mjs';
import { createIssueTagLimitUnlockUseCase } from './application/issueTagLimitUnlock.mjs';
import { createCustomerAndProjectUseCases } from './application/manageCustomersAndProjects.mjs';
import { createSeatLifecycleUseCases } from './application/manageSeatLifecycle.mjs';
import { createRedeemTagLimitUnlockUseCase } from './application/redeemTagLimitUnlock.mjs';
import { createSignRuntimeBundleUseCase } from './application/signRuntimeBundle.mjs';
import { assertClockPort, createSystemClock } from './ports/clockPort.mjs';
import { assertKeyVaultPort } from './ports/keyVaultPort.mjs';
import { assertLicenseRepositoryPort } from './ports/licenseRepositoryPort.mjs';
import { createLicenseHttpServer } from './transport/httpServer.mjs';
import { buildLicenseRoutes } from './transport/routes.mjs';

export async function createLicenseAuthorityApp({
  repository,
  keyVault,
  clock = createSystemClock(),
  adminApiToken,
  trustProxy = false,
  trustedProxies = [],
  trustedProxyHops = 1,
  publicRateLimit = { maxRequests: 25, windowMs: 60_000 },
  adminAuthFailRateLimit = { maxRequests: 15, windowMs: 60_000 },
  logger = console,
}) {
  assertLicenseRepositoryPort(repository);
  assertKeyVaultPort(keyVault);
  assertClockPort(clock);

  await repository.migrate();

  const activePub = await keyVault.ensureActiveKeyBundle();
  await repository.upsertSigningKeyPublic({
    keyId: activePub.keyId,
    suiteName: activePub.suiteName,
    sigAlgorithms: activePub.sigAlgorithms,
    kemAlgorithms: activePub.kemAlgorithms,
    ed25519PublicPem: activePub.ed25519PublicPem,
    mlDsa65PublicPem: activePub.mlDsa65PublicPem,
    slhDsaPublicPem: activePub.slhDsaPublicPem,
    x25519PublicPem: activePub.x25519PublicPem,
    mlKemPublicPem: activePub.mlKemPublicPem,
    hqcPublicB64: activePub.hqcPublicB64 || null,
    publicFingerprint: activePub.publicFingerprint,
    vaultKeyRef: `vault://${activePub.keyId}`,
    status: 'active',
  });

  const useCases = {
    customerProjects: createCustomerAndProjectUseCases({ repository, clock }),
    issueInstallLicense: createIssueInstallLicenseUseCase({ repository, keyVault, clock }),
    activateDevice: createActivateDeviceUseCases({ repository, keyVault, clock }),
    issueTagLimitUnlock: createIssueTagLimitUnlockUseCase({ repository, keyVault, clock }),
    redeemTagLimitUnlock: createRedeemTagLimitUnlockUseCase({ repository, keyVault, clock }),
    seatLifecycle: createSeatLifecycleUseCases({ repository, clock }),
    signRuntimeBundle: createSignRuntimeBundleUseCase({ repository, keyVault, clock }),
  };

  const routes = buildLicenseRoutes({
    ...useCases,
    keyVault,
    clock,
  });

  const server = createLicenseHttpServer({
    routes,
    adminApiToken,
    trustProxy,
    trustedProxies,
    trustedProxyHops,
    publicRateLimit,
    adminAuthFailRateLimit,
    onAdminAuthFailure: async ({ ipAddress, ispOrg, pathname, method }) => {
      await repository.withTransaction(async (tx) => {
        await tx.appendAuditLog({
          eventType: 'ADMIN_AUTH_FAILED',
          severity: 'warn',
          actor: 'unauthenticated',
          ipAddress,
          ispOrg,
          details: { method, pathname },
          createdAt: clock.nowIso(),
        });
      });
    },
    logger,
  });

  return Object.freeze({
    server,
    useCases,
    repository,
    keyVault,
    clock,
    activeKeyId: activePub.keyId,
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      return server.address();
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      await repository.close();
    },
  });
}
