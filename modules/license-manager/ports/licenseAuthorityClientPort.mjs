// Port Contract for Mother System -> Central License Authority HTTP/HTTPS communication.

const REQUIRED_CLIENT_METHODS = [
  'getHealth',
  'getPublicKeys',
  'listCustomers',
  'createCustomer',
  'registerProject',
  'getProject',
  'listLicenses',
  'getLicenseDetails',
  'issueInstallLicense',
  'revokeLicense',
  'deactivateSeat',
  'issueTagLimitUnlock',
  'verifyAuditIntegrity',
  'signRuntimeBundle',
];

export function assertLicenseAuthorityClientPort(client) {
  if (!client || typeof client !== 'object') {
    throw new Error('LicenseAuthorityClientPort must be an object.');
  }
  for (const method of REQUIRED_CLIENT_METHODS) {
    if (typeof client[method] !== 'function') {
      throw new Error(`LicenseAuthorityClientPort missing method "${method}".`);
    }
  }
  return client;
}
