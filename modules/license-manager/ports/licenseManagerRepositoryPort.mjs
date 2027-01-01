// Port Contract for Mother System License Manager encrypted SQLite repository.

const REQUIRED_REPO_METHODS = [
  'getStoredConfig',
  'saveConfig',
  'recordInstallerBuild',
  'getInstallerBuild',
  'listInstallerBuilds',
  'close',
];

export function assertLicenseManagerRepositoryPort(repo) {
  if (!repo || typeof repo !== 'object') {
    throw new Error('LicenseManagerRepositoryPort must be an object.');
  }
  for (const method of REQUIRED_REPO_METHODS) {
    if (typeof repo[method] !== 'function') {
      throw new Error(`LicenseManagerRepositoryPort missing method "${method}".`);
    }
  }
  return repo;
}
