// License Repository Port — strict persistence boundary for Neon PostgreSQL (and SQLite test adapter).
// All multi-step state mutations MUST run inside withTransaction(async (tx) => ...).

const REQUIRED_METHODS = [
  'migrate',
  'close',
  'withTransaction',
  'upsertSigningKeyPublic',
  'getActiveSigningKey',
  'listSigningKeys',
  'createCustomer',
  'getCustomerById',
  'listCustomers',
  'upsertProject',
  'getProjectById',
  'createInstallLicense',
  'getLicenseById',
  'getLicenseByKeyHash',
  'getLicenseByKeyHashForUpdate',
  'getLicenseByIdForUpdate',
  'listLicenses',
  'updateLicenseStatus',
  'updateLicenseQuota',
  'listActiveActivations',
  'listActivationsByLicense',
  'getActivationById',
  'insertActivation',
  'updateActivationOnReactivate',
  'updateActivationStatus',
  'updateActivationQuotaAndCertVersion',
  'insertTagUnlock',
  'getTagUnlockByKeyHash',
  'getTagUnlockByGrantId',
  'listTagUnlocksByLicense',
  'updateTagUnlockStatus',
  'insertTagUnlockRedemption',
  'listTagUnlockRedemptions',
  'insertIssuedCertificate',
  'listCertificatesByActivation',
  'revokeCertificatesByActivation',
  'revokeCertificatesByLicense',
  'appendAuditLog',
  'listAuditLogs',
  'listAuditLogsAfter',
];

export function assertLicenseRepositoryPort(repo) {
  if (!repo || typeof repo !== 'object') {
    throw new Error('LicenseRepositoryPort implementation is required.');
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof repo[method] !== 'function') {
      throw new Error(`LicenseRepositoryPort is missing required method "${method}".`);
    }
  }
  return repo;
}
