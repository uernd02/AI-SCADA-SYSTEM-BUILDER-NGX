// Port Contract for Separate Hardened Windows Installer Packaging & Artifact Containment.

const REQUIRED_INSTALLER_METHODS = [
  'getNativeBinariesStatus',
  'buildHardenedInstallerFromZip',
  'resolveArtifactFile',
];

export function assertHardenedInstallerPort(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new Error('HardenedInstallerPort must be an object.');
  }
  for (const method of REQUIRED_INSTALLER_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`HardenedInstallerPort missing method "${method}".`);
    }
  }
  return adapter;
}
