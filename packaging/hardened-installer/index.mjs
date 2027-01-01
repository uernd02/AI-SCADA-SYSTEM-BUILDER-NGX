// Public entrypoint for MERGE AI SCADA Hardened Runtime Packaging & Native Enforcer Bridge (Phase 2).
// Completely separate from `modules/_core/exportRuntimeZip.mjs`.

export {
  assertNoEmbeddedPrivateKeyContent,
  INSTALLER_TRAILER_BYTES,
  INSTALLER_TRAILER_MAGIC,
  normalizeInstallerBuildSpec,
  sanitizeSlug,
  validateBundleRelativePath,
} from './domain/bundlePolicy.mjs';
export { generateWixV4Source } from './domain/wxsGenerator.mjs';
export {
  loadNativeLicenseEnforcer,
  registerNativeHqcProvider,
  resolveNativeBinaries,
} from './adapters/nativeEnforcerBridge.mjs';
export {
  buildHardenedWindowsInstaller,
  buildHardenedWindowsInstallerWithRemoteSigner,
} from './adapters/installerBuilder.mjs';
