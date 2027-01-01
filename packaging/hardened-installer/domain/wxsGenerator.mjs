// Pure Enterprise WiX v4 (.wxs) MSI Recipe Generator (Phase 2.3).
// Produces an ICE38/ICE64-compliant per-user WiX v4 manifest (HKCU RegistryValue KeyPaths + RemoveFolder)
// for GPO/SCCM `.msi` deployment alongside our zero-dependency native Rust `.exe` installer.

import { createHash } from 'node:crypto';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function deterministicGuid(seed) {
  const hex = createHash('sha256').update(`NGX-WIX-GUID-V2:${seed}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${(8 + (parseInt(hex.slice(16, 17), 16) % 4)).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ]
    .join('-')
    .toUpperCase();
}

function msiVersion(semver) {
  const parts = String(semver || '1.0.0')
    .split(/[-+]/)[0]
    .split('.')
    .map((p) => Math.max(0, Math.min(65535, Number.parseInt(p, 10) || 0)));
  return `${parts[0] ?? 1}.${parts[1] ?? 0}.${parts[2] ?? 0}.0`;
}

/**
 * Generate a clean, ICE38/ICE64-compliant WiX v4 XML source file for compiling a Windows `.msi` package.
 */
export function generateWixV4Source({
  projectId,
  projectName,
  version,
  publisher,
  defaultInstallDirName,
  bundleFilename,
  enforcerExeFilename = 'ngx-license-enforcer.exe',
  enforcerAddonFilename = 'ngx-license-enforcer.win32-x64-msvc.node',
}) {
  const upgradeCode = deterministicGuid(`upgrade:${projectId}`);
  const bundleCompGuid = deterministicGuid(`bundle:${projectId}:${version}`);
  const nativeCompGuid = deterministicGuid(`native:${projectId}:${version}`);
  const ver = msiVersion(version);
  const regKey = `Software\\MERGE-SCADA\\MSI\\${escapeXml(defaultInstallDirName)}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
  <Package
    Name="MERGE AI SCADA - ${escapeXml(projectName)}"
    Manufacturer="${escapeXml(publisher)}"
    Version="${escapeXml(ver)}"
    UpgradeCode="${upgradeCode}"
    Scope="perUser">

    <MajorUpgrade DowngradeErrorMessage="A newer version of MERGE AI SCADA - ${escapeXml(projectName)} is already installed." />
    <MediaTemplate EmbedCab="yes" />

    <StandardDirectory Id="LocalAppDataFolder">
      <Directory Id="MERGE_ROOT" Name="MERGE-SCADA">
        <Directory Id="INSTALLFOLDER" Name="${escapeXml(defaultInstallDirName)}">
          <Directory Id="NATIVEFOLDER" Name="native" />
        </Directory>
      </Directory>
    </StandardDirectory>

    <ComponentGroup Id="ProductComponents" Directory="INSTALLFOLDER">
      <Component Id="SignedRuntimeBundle" Guid="${bundleCompGuid}">
        <RegistryValue Root="HKCU" Key="${regKey}" Name="BundleInstalled" Type="integer" Value="1" KeyPath="yes" />
        <File Id="SignedBundleFile" Source="${escapeXml(bundleFilename)}" />
        <RemoveFolder Id="RemoveInstallFolder" Directory="INSTALLFOLDER" On="uninstall" />
        <RemoveFolder Id="RemoveMergeRoot" Directory="MERGE_ROOT" On="uninstall" />
      </Component>
    </ComponentGroup>

    <ComponentGroup Id="NativeEnforcerComponents" Directory="NATIVEFOLDER">
      <Component Id="NativeEnforcerBinaries" Guid="${nativeCompGuid}">
        <RegistryValue Root="HKCU" Key="${regKey}" Name="NativeInstalled" Type="integer" Value="1" KeyPath="yes" />
        <File Id="NativeEnforcerExe" Source="native\\${escapeXml(enforcerExeFilename)}" />
        <File Id="NativeEnforcerNode" Source="native\\${escapeXml(enforcerAddonFilename)}" />
        <RemoveFolder Id="RemoveNativeFolder" Directory="NATIVEFOLDER" On="uninstall" />
      </Component>
    </ComponentGroup>

    <Feature Id="MainFeature" Title="MERGE AI SCADA Hardened Runtime" Level="1">
      <ComponentGroupRef Id="ProductComponents" />
      <ComponentGroupRef Id="NativeEnforcerComponents" />
    </Feature>
  </Package>
</Wix>
`;
}
