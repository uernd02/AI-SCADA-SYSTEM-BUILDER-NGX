// Declarative HTTP Route Table for Central License Authority.
// Pure wiring from HTTP endpoints to Application Use Cases (ZERO business logic here).
// Route params are decoded safely by httpServer.mjs before invoking handlers.

export function buildLicenseRoutes({
  customerProjects,
  issueInstallLicense,
  activateDevice,
  issueTagLimitUnlock,
  redeemTagLimitUnlock,
  seatLifecycle,
  signRuntimeBundle,
  keyVault,
  clock,
}) {
  return [
    {
      method: 'GET',
      pattern: /^\/health$/,
      requireAdmin: false,
      rateLimited: false,
      handler: async () => ({
        service: 'ngx-scada-license-authority',
        status: 'healthy',
        serverUtc: clock.nowIso(),
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/public-keys$/,
      requireAdmin: false,
      rateLimited: false,
      handler: async () => {
        const active = await keyVault.getActiveKeyPublicBundle();
        const all = await keyVault.listPublicBundles();
        return {
          activeKeyId: active.keyId,
          keys: all,
        };
      },
    },

    // =========================================================================
    // Public Client Runtime Endpoints (Rate-Limited, Cryptographically Verified)
    // =========================================================================
    {
      method: 'POST',
      pattern: /^\/api\/v1\/activate$/,
      requireAdmin: false,
      rateLimited: true,
      rateBucket: 'activate',
      handler: async ({ body, ipAddress, ispOrg }) =>
        activateDevice.activateOnline(body, { ipAddress, ispOrg, actor: 'client-online' }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/activate\/airgap$/,
      requireAdmin: false,
      rateLimited: true,
      rateBucket: 'activate',
      handler: async ({ body, ipAddress, ispOrg }) =>
        activateDevice.activateAirGap(body, { ipAddress, ispOrg, actor: 'airgap-portal' }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/unlock-tags\/redeem$/,
      requireAdmin: false,
      rateLimited: true,
      rateBucket: 'unlock-redeem',
      handler: async ({ body, ipAddress, ispOrg }) =>
        redeemTagLimitUnlock(body, { ipAddress, ispOrg }),
    },

    // =========================================================================
    // Vendor Admin Portal & Mother System Endpoints (Timing-Safe Bearer Auth)
    // =========================================================================
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/customers$/,
      requireAdmin: true,
      successStatus: 201,
      handler: async ({ body, actor }) => ({
        customer: await customerProjects.createCustomer(body, actor),
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/admin\/customers$/,
      requireAdmin: true,
      handler: async () => ({
        customers: await customerProjects.listCustomers(),
      }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/projects$/,
      requireAdmin: true,
      successStatus: 201,
      handler: async ({ body, actor }) => ({
        project: await customerProjects.registerProject(body, actor),
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/admin\/projects\/(?<projectId>[^/]+)$/,
      requireAdmin: true,
      handler: async ({ params }) => ({
        project: await customerProjects.getProject(params.projectId),
      }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/licenses$/,
      requireAdmin: true,
      successStatus: 201,
      handler: async ({ body, actor }) => issueInstallLicense(body, actor),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/admin\/licenses$/,
      requireAdmin: true,
      handler: async ({ query }) => ({
        licenses: await seatLifecycle.listLicenses({
          customerId: query.customerId || null,
          projectId: query.projectId || null,
        }),
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/admin\/licenses\/(?<licenseId>[^/]+)$/,
      requireAdmin: true,
      handler: async ({ params }) => seatLifecycle.getLicenseDetails(params.licenseId),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/licenses\/(?<licenseId>[^/]+)\/revoke$/,
      requireAdmin: true,
      handler: async ({ params, body, actor }) => ({
        license: await seatLifecycle.revokeLicense({
          licenseId: params.licenseId,
          reason: body.reason || '',
          actor,
        }),
      }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/activations\/(?<activationId>[^/]+)\/deactivate$/,
      requireAdmin: true,
      handler: async ({ params, body, actor }) =>
        seatLifecycle.deactivateSeat({
          activationId: params.activationId,
          reason: body.reason || 'rma_replaced',
          note: body.note || '',
          actor,
        }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/licenses\/(?<licenseId>[^/]+)\/unlock-tags$/,
      requireAdmin: true,
      successStatus: 201,
      handler: async ({ params, body, actor }) =>
        issueTagLimitUnlock({ ...body, licenseId: params.licenseId }, actor),
    },
    {
      method: 'POST',
      pattern: /^\/api\/v1\/admin\/bundles\/sign$/,
      requireAdmin: true,
      maxBodyBytes: 4 * 1024 * 1024,
      handler: async ({ body, actor }) => signRuntimeBundle(body, actor),
    },
    {
      method: 'GET',
      pattern: /^\/api\/v1\/admin\/audit\/verify$/,
      requireAdmin: true,
      handler: async ({ query }) =>
        seatLifecycle.verifyAuditIntegrity({
          batchSize: query.batchSize ? Number(query.batchSize) : 1000,
        }),
    },
  ];
}
