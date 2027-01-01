// Adapter for Separate Hardened Windows Installer Packaging, Secret Scrubbing & Safe Artifact Containment.
// Isolates ALL filesystem, temp-dir, zip extraction, and `packaging/hardened-installer` operations
// cleanly outside the Application Service layer (`application/licenseManagerService.mjs`).

import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpError } from '../../_core/httpUtils.mjs';
import { extractZipBuffer } from '../../_core/zipBuilder.mjs';
import {
  buildHardenedWindowsInstallerWithRemoteSigner,
  resolveNativeBinaries,
} from '../../../packaging/hardened-installer/index.mjs';

const __adapterDir = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_LICENSE_SRC_DIR = path.resolve(__adapterDir, '..', '..', 'runtime-license');

function copyDirNoSymlinks(srcDir, dstDir) {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  const entries = readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absSrc = path.join(srcDir, entry.name);
    const stat = lstatSync(absSrc);
    if (stat.isSymbolicLink()) continue;
    const absDst = path.join(dstDir, entry.name);
    if (stat.isDirectory()) {
      copyDirNoSymlinks(absSrc, absDst);
    } else if (stat.isFile()) {
      copyFileSync(absSrc, absDst);
    }
  }
}

function buildSafeBuildId(projectId) {
  const slug = String(projectId || 'scada')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'scada';
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rnd = randomBytes(4).toString('hex');
  return `inst-${slug}-${ts}-${rnd}`;
}

function stripForbiddenSecretsFromDir(rootDir, currentDir = rootDir) {
  const items = readdirSync(currentDir, { withFileTypes: true });
  for (const item of items) {
    const abs = path.join(currentDir, item.name);
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      rmSync(abs, { force: true });
      continue;
    }
    const lowerName = item.name.toLowerCase();
    const relLower = path.relative(rootDir, abs).replace(/\\/g, '/').toLowerCase();
    const isForbiddenDir =
      stat.isDirectory() && (
        relLower === 'data/private' ||
        relLower.endsWith('/data/private') ||
        relLower === 'private-vault' ||
        relLower.endsWith('/private-vault')
      );
    const isForbiddenFile =
      stat.isFile() && (
        lowerName === '.env' ||
        (lowerName.startsWith('.env.') && lowerName !== '.env.example') ||
        lowerName === '.ngx-runtime-integrity.json' ||
        lowerName.endsWith('.ngxlic') ||
        lowerName.endsWith('.dpapi') ||
        lowerName.endsWith('.req') ||
        lowerName.endsWith('.pem.key') ||
        lowerName === 'license-vault.sqlite' ||
        lowerName === 'license-vault.sqlite-wal' ||
        lowerName === 'license-vault.sqlite-shm' ||
        lowerName.startsWith('ngx-license-manager.sqlite') ||
        lowerName === 'ngx-license-manager.key' ||
        lowerName.startsWith('standalone-runner.sqlite') ||
        lowerName === 'standalone-runner.key' ||
        lowerName.startsWith('ngx-builder-auth.sqlite') ||
        lowerName === 'ask-ai.sqlite' ||
        lowerName.startsWith('ask-ai.sqlite-') ||
        lowerName.includes('vendor-ed25519.key') ||
        lowerName.includes('ngx-pqc-vault') ||
        lowerName.includes('ngx-ai.key') ||
        lowerName.includes('ask-ai-admin.token')
      );
    if (isForbiddenDir || isForbiddenFile) {
      rmSync(abs, { recursive: true, force: true });
      continue;
    }
    if (stat.isDirectory()) {
      stripForbiddenSecretsFromDir(rootDir, abs);
    }
  }
}

function mapPackagingError(err) {
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
    return err;
  }
  const msg = String(err?.message || 'Hardened installer build failed.');
  if (/not found|missing/i.test(msg) && /stub|enforcer|addon/i.test(msg)) {
    return createHttpError(503, 'Compiled native Windows installer binaries are missing on this host.', {
      code: 'NATIVE_BINARIES_UNAVAILABLE',
    });
  }
  if (/security policy|security violation|forbidden|version|projectId|invalid|traversal/i.test(msg)) {
    return createHttpError(400, msg.slice(0, 400), { code: 'INSTALLER_POLICY_REJECTED' });
  }
  if (/remote|signature|rejected|mismatch|enforcer/i.test(msg)) {
    return createHttpError(502, msg.slice(0, 400), { code: 'INSTALLER_REMOTE_SIGN_FAILED' });
  }
  return createHttpError(500, 'Hardened installer packaging failed.', { code: 'INSTALLER_BUILD_FAILED' });
}

export function createHardenedInstallerAdapter({ dataDir }) {
  if (!dataDir) {
    throw new Error('createHardenedInstallerAdapter requires dataDir.');
  }
  const buildsRootDir = path.resolve(dataDir, 'hardened-installers');
  mkdirSync(buildsRootDir, { recursive: true });

  function getNativeBinariesStatus() {
    const binaries = resolveNativeBinaries();
    return {
      addonReady: Boolean(binaries.addonPath && existsSync(binaries.addonPath)),
      installerStubReady: Boolean(binaries.installerStubPath && existsSync(binaries.installerStubPath)),
      cliReady: Boolean(binaries.cliPath && existsSync(binaries.cliPath)),
    };
  }

  async function buildHardenedInstallerFromZip({
    projectId,
    projectName,
    version,
    publisher,
    includeNativeEnforcer,
    zipBuffer,
    runtimePolicy,
    signManifestRemote,
  }) {
    const buildId = buildSafeBuildId(projectId);
    const outputDir = path.join(buildsRootDir, buildId);
    const tempExtractDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-hardened-export-src-'));

    try {
      const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
      extractZipBuffer(buf, tempExtractDir);
      stripForbiddenSecretsFromDir(tempExtractDir);

      // Inject Phase 4 Runtime License Gate, Fixed-Offline Enforcer & Redundant Pair Sync module
      // (fail-closed if module is missing; clears destination first so zero stale files survive!)
      if (!existsSync(path.join(RUNTIME_LICENSE_SRC_DIR, 'index.mjs'))) {
        throw createHttpError(
          503,
          'Phase 4 runtime-license module (`modules/runtime-license/index.mjs`) is missing on build host.',
          { code: 'RUNTIME_LICENSE_MODULE_MISSING' }
        );
      }
      const runtimeLicenseDestDir = path.join(tempExtractDir, 'modules', 'runtime-license');
      rmSync(runtimeLicenseDestDir, { recursive: true, force: true });
      copyDirNoSymlinks(RUNTIME_LICENSE_SRC_DIR, runtimeLicenseDestDir);

      // Write non-secret runtime licensing policy (public key + project metadata ONLY; zero active licenses!)
      const configDir = path.join(tempExtractDir, 'config');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(
        path.join(configDir, 'runtime-license-policy.json'),
        JSON.stringify({ ...runtimePolicy, buildId }, null, 2),
        'utf8'
      );

      const buildRes = await buildHardenedWindowsInstallerWithRemoteSigner({
        projectId,
        projectName,
        version,
        publisher,
        buildId,
        sourceDir: tempExtractDir,
        outputDir,
        includeNativeEnforcer,
        signManifestRemote,
      });

      return {
        ...buildRes,
        buildId,
        outputDir,
      };
    } catch (err) {
      rmSync(outputDir, { recursive: true, force: true });
      throw mapPackagingError(err);
    } finally {
      rmSync(tempExtractDir, { recursive: true, force: true });
    }
  }

  function resolveArtifactFile({ buildId, filename }) {
    const expectedDir = path.resolve(buildsRootDir, buildId);
    const rootPrefix = buildsRootDir.endsWith(path.sep) ? buildsRootDir : `${buildsRootDir}${path.sep}`;
    if (!expectedDir.startsWith(rootPrefix)) {
      throw createHttpError(403, 'Artifact directory escaped build containment root.', {
        code: 'FORBIDDEN_ARTIFACT_PATH',
      });
    }
    if (!existsSync(expectedDir)) {
      throw createHttpError(404, 'Build artifact directory is no longer present on disk.', {
        code: 'ARTIFACT_MISSING',
      });
    }
    const dirStat = lstatSync(expectedDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw createHttpError(403, 'Artifact directory cannot be a symbolic link.', {
        code: 'INVALID_ARTIFACT_DIR',
      });
    }

    const filePath = path.resolve(expectedDir, path.basename(filename));
    if (!filePath.startsWith(rootPrefix) || !filePath.startsWith(`${expectedDir}${path.sep}`)) {
      throw createHttpError(403, 'Artifact path escaped build containment directory.', {
        code: 'FORBIDDEN_ARTIFACT_PATH',
      });
    }
    if (!existsSync(filePath)) {
      throw createHttpError(404, 'Artifact file is no longer present on disk.', {
        code: 'ARTIFACT_MISSING',
      });
    }
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw createHttpError(403, 'Artifact cannot be a symbolic link or directory.', {
        code: 'INVALID_ARTIFACT_FILE',
      });
    }

    return {
      filePath,
      size: stat.size,
    };
  }

  return Object.freeze({
    getNativeBinariesStatus,
    buildHardenedInstallerFromZip,
    resolveArtifactFile,
  });
}
