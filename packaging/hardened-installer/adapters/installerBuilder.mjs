// Hardened Runtime Bundle (.ngxbundle) & Native Windows Installer (.exe / .wxs) Builder (Phase 2.3).
// COMPLETELY SEPARATE from `modules/_core/exportRuntimeZip.mjs` (existing ZIP pipeline untouched!).
//
// Produces:
//   1. Encrypted + Triple-Hybrid PQC Signed `.ngxbundle` (AES-256-GCM + Ed25519 + ML-DSA-65 + SLH-DSA)
//   2. Self-Contained Native Windows Installer `MERGE-SCADA-<Slug>-Setup.exe` (Rust stub + signed bundle + NGXINST2 SHA3 trailer)
//   3. Enterprise WiX v4 `.wxs` MSI recipe (and optional `.msi` build if WiX CLI is present on build host)

import { createCipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  assertNoEmbeddedPrivateKeyContent,
  INSTALLER_TRAILER_MAGIC,
  normalizeInstallerBuildSpec,
  validateBundleRelativePath,
} from '../domain/bundlePolicy.mjs';
import { generateWixV4Source } from '../domain/wxsGenerator.mjs';
import { loadNativeLicenseEnforcer, resolveNativeBinaries } from './nativeEnforcerBridge.mjs';

function stageEntriesFromDirectory(sourceDir, stagingDir, relPrefix = '') {
  const items = readdirSync(sourceDir, { withFileTypes: true });
  for (const item of items) {
    const absSrc = path.join(sourceDir, item.name);
    const stat = lstatSync(absSrc);
    if (stat.isSymbolicLink()) {
      throw new Error(`Security policy violation: symlink not permitted in staging source: ${absSrc}`);
    }
    const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (stat.isDirectory()) {
      stageEntriesFromDirectory(absSrc, stagingDir, rel);
    } else if (stat.isFile()) {
      const cleanRel = validateBundleRelativePath(rel);
      const data = readFileSync(absSrc);
      assertNoEmbeddedPrivateKeyContent(cleanRel, data);
      const absDst = path.join(stagingDir, cleanRel);
      mkdirSync(path.dirname(absDst), { recursive: true });
      writeFileSync(absDst, data);
    }
  }
}

function stageEntriesFromMap(filesMap, stagingDir) {
  for (const [rawRel, rawContent] of Object.entries(filesMap)) {
    const cleanRel = validateBundleRelativePath(rawRel);
    const buf = Buffer.isBuffer(rawContent)
      ? rawContent
      : Buffer.from(String(rawContent), 'utf8');
    assertNoEmbeddedPrivateKeyContent(cleanRel, buf);
    const absDst = path.join(stagingDir, cleanRel);
    mkdirSync(path.dirname(absDst), { recursive: true });
    writeFileSync(absDst, buf);
  }
}

function buildInstallerTrailer(bundleOffset, bundleLen, metaOffset, metaLen, bundleBytes, metaBytes) {
  const trailer = Buffer.alloc(72);
  trailer.writeBigUInt64LE(BigInt(bundleOffset), 0);
  trailer.writeBigUInt64LE(BigInt(bundleLen), 8);
  trailer.writeBigUInt64LE(BigInt(metaOffset), 16);
  trailer.writeBigUInt64LE(BigInt(metaLen), 24);
  const sha3 = createHash('sha3-256').update(bundleBytes).update(metaBytes).digest();
  sha3.copy(trailer, 32);
  Buffer.from(INSTALLER_TRAILER_MAGIC, 'ascii').copy(trailer, 64);
  return trailer;
}

/**
 * Build a complete PQC-signed `.ngxbundle`, native Windows `.exe` installer, and WiX v4 `.wxs` recipe.
 *
 * @param {{
 *   projectId: string,
 *   projectName: string,
 *   version?: string,
 *   publisher?: string,
 *   buildId?: string,
 *   sourceDir?: string,
 *   files?: Record<string, Buffer | string>,
 *   outputDir: string,
 *   vendorPrivateKey: object,
 *   vendorPublicKey: object,
 *   includeNativeEnforcer?: boolean,
 *   enforcer?: object,
 * }} options
 */
export function buildHardenedWindowsInstaller(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('options object is required.');
  }
  const spec = normalizeInstallerBuildSpec(options);
  if (!options.outputDir) throw new Error('outputDir is required.');
  if (!options.vendorPrivateKey || !options.vendorPublicKey) {
    throw new Error('vendorPrivateKey and vendorPublicKey bundles are required for PQC signing.');
  }
  if (!options.sourceDir && !options.files) {
    throw new Error('Either sourceDir or files map is required.');
  }

  const enforcer = options.enforcer || loadNativeLicenseEnforcer();
  const binaries = resolveNativeBinaries();
  if (!binaries.installerStubPath || !existsSync(binaries.installerStubPath)) {
    throw new Error('Compiled native Windows installer stub (ngx-installer-stub.exe) not found.');
  }

  const outputDir = path.resolve(options.outputDir);
  mkdirSync(outputDir, { recursive: true });

  const stagingDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-hardened-stage-'));
  const sealSecret = randomBytes(32);
  try {
    if (options.sourceDir) {
      stageEntriesFromDirectory(path.resolve(options.sourceDir), stagingDir);
    }
    if (options.files) {
      stageEntriesFromMap(options.files, stagingDir);
    }

    // Automatically embed the compiled native Rust license enforcer binaries into the runtime payload
    if (options.includeNativeEnforcer !== false) {
      const nativeDestDir = path.join(stagingDir, 'native');
      mkdirSync(nativeDestDir, { recursive: true });
      if (binaries.addonPath && existsSync(binaries.addonPath)) {
        copyFileSync(
          binaries.addonPath,
          path.join(nativeDestDir, 'ngx-license-enforcer.win32-x64-msvc.node')
        );
      }
      if (binaries.cliPath && existsSync(binaries.cliPath)) {
        copyFileSync(binaries.cliPath, path.join(nativeDestDir, 'ngx-license-enforcer.exe'));
      }
    }

    const sealSecretB64 = sealSecret.toString('base64');
    const bundlePath = path.join(outputDir, spec.bundleFilename);

    // 1. Seal & Triple-Hybrid PQC Sign `.ngxbundle` via compiled Rust enforcer
    const signedManifest = enforcer.sealRuntimeBundle({
      stagingDir,
      outputBundlePath: bundlePath,
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      buildId: spec.buildId,
      builtAt: spec.builtAt,
      sealSecretB64,
      vendorPrivateKey: options.vendorPrivateKey,
    });

    // 2. Assemble self-contained Native Windows Installer `.exe`
    const stubBytes = readFileSync(binaries.installerStubPath);
    const bundleBytes = readFileSync(bundlePath);
    const installerMeta = {
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      buildId: spec.buildId,
      publisher: spec.publisher,
      defaultInstallDirName: spec.defaultInstallDirName,
      sealSecretB64,
      vendorPublicKey: options.vendorPublicKey,
    };
    const metaBytes = Buffer.from(JSON.stringify(installerMeta), 'utf8');

    const bundleOffset = stubBytes.length;
    const metaOffset = bundleOffset + bundleBytes.length;
    const trailer = buildInstallerTrailer(
      bundleOffset,
      bundleBytes.length,
      metaOffset,
      metaBytes.length,
      bundleBytes,
      metaBytes
    );

    const installerExePath = path.join(outputDir, spec.installerExeName);
    const finalExeBytes = Buffer.concat([stubBytes, bundleBytes, metaBytes, trailer]);
    writeFileSync(installerExePath, finalExeBytes);

    // 3. Stage native binaries alongside outputDir/native/ so WiX v4 `.wxs` compiles directly in outputDir
    const outNativeDir = path.join(outputDir, 'native');
    mkdirSync(outNativeDir, { recursive: true });
    if (binaries.addonPath && existsSync(binaries.addonPath)) {
      copyFileSync(
        binaries.addonPath,
        path.join(outNativeDir, 'ngx-license-enforcer.win32-x64-msvc.node')
      );
    }
    if (binaries.cliPath && existsSync(binaries.cliPath)) {
      copyFileSync(binaries.cliPath, path.join(outNativeDir, 'ngx-license-enforcer.exe'));
    }

    const wxsPath = path.join(outputDir, spec.wxsFilename);
    const wxsXml = generateWixV4Source({
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      publisher: spec.publisher,
      defaultInstallDirName: spec.defaultInstallDirName,
      bundleFilename: spec.bundleFilename,
    });
    writeFileSync(wxsPath, wxsXml, 'utf8');

    const installerSha256 = createHash('sha256').update(finalExeBytes).digest('hex');
    const bundleSha256 = createHash('sha256').update(bundleBytes).digest('hex');

    return {
      ok: true,
      spec,
      installerExePath,
      installerBytes: finalExeBytes.length,
      installerSha256,
      bundlePath,
      bundleBytes: bundleBytes.length,
      bundleSha256,
      wxsPath,
      signedManifest,
    };
  } finally {
    sealSecret.fill(0);
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

const RUNTIME_BUNDLE_MAGIC = 'NGXBND02';
const RUNTIME_BUNDLE_SCHEMA = 'ngx.scada.runtime_bundle.v2';
const DOMAIN_SEP_RUNTIME_BUNDLE = 'NGX-SCADA-BUNDLE-V2\0';
const PACK_ENTRY_MAGIC = Buffer.from('NF02', 'ascii');
const MAX_BUNDLE_FILES = 25_000;
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;

function collectStagedFilesSorted(rootDir, currentDir = rootDir, entries = [], seenLower = new Set()) {
  const items = readdirSync(currentDir, { withFileTypes: true });
  for (const item of items) {
    const absPath = path.join(currentDir, item.name);
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Security policy violation: symlink not permitted in staging dir: ${absPath}`);
    }
    if (stat.isDirectory()) {
      collectStagedFilesSorted(rootDir, absPath, entries, seenLower);
    } else if (stat.isFile()) {
      const rel = path.relative(rootDir, absPath).replace(/\\/g, '/');
      if (rel === '.ngx-runtime-integrity.json') continue;
      const cleanRel = validateBundleRelativePath(rel);
      const lowerKey = cleanRel.toLowerCase();
      if (seenLower.has(lowerKey)) {
        throw new Error(`Case-insensitive duplicate path collision in bundle: "${cleanRel}".`);
      }
      seenLower.add(lowerKey);
      if (entries.length >= MAX_BUNDLE_FILES) {
        throw new Error('Bundle exceeds maximum file count limit.');
      }
      entries.push({ relPath: cleanRel, absPath });
    }
  }
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return entries;
}

/**
 * Build a Triple-Hybrid PQC signed `.ngxbundle`, self-contained native Windows `.exe` installer,
 * and WiX v4 `.wxs` recipe WITHOUT holding or touching the Vendor Private Key in Mother System.
 *
 * Delegates manifest signing remotely to the Central License Server (`POST /api/v1/admin/bundles/sign`)
 * and verifies the resulting `.ngxbundle` immediately with the compiled native Rust enforcer.
 *
 * @param {{
 *   projectId: string,
 *   projectName: string,
 *   version?: string,
 *   publisher?: string,
 *   buildId?: string,
 *   sourceDir?: string,
 *   files?: Record<string, Buffer | string>,
 *   outputDir: string,
 *   signManifestRemote: (unsignedPayload: object) => Promise<{ signedManifest: object, vendorPublicKey: object }>,
 *   includeNativeEnforcer?: boolean,
 *   enforcer?: object,
 * }} options
 */
export async function buildHardenedWindowsInstallerWithRemoteSigner(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('options object is required.');
  }
  const spec = normalizeInstallerBuildSpec(options);
  if (!options.outputDir) throw new Error('outputDir is required.');
  if (typeof options.signManifestRemote !== 'function') {
    throw new Error('signManifestRemote(unsignedPayload) callback is required for isolated remote PQC signing.');
  }
  if (!options.sourceDir && !options.files) {
    throw new Error('Either sourceDir or files map is required.');
  }

  const enforcer = options.enforcer || loadNativeLicenseEnforcer();
  const binaries = resolveNativeBinaries();
  if (!binaries.installerStubPath || !existsSync(binaries.installerStubPath)) {
    throw new Error('Compiled native Windows installer stub (ngx-installer-stub.exe) not found.');
  }

  const outputDir = path.resolve(options.outputDir);
  mkdirSync(outputDir, { recursive: true });

  const stagingDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-hardened-remote-'));
  const sealSecret = randomBytes(32);
  let aesKey = null;
  try {
    if (options.sourceDir) {
      stageEntriesFromDirectory(path.resolve(options.sourceDir), stagingDir);
    }
    if (options.files) {
      stageEntriesFromMap(options.files, stagingDir);
    }

    if (options.includeNativeEnforcer !== false) {
      const nativeDestDir = path.join(stagingDir, 'native');
      mkdirSync(nativeDestDir, { recursive: true });
      if (binaries.addonPath && existsSync(binaries.addonPath)) {
        copyFileSync(
          binaries.addonPath,
          path.join(nativeDestDir, 'ngx-license-enforcer.win32-x64-msvc.node')
        );
      }
      if (binaries.cliPath && existsSync(binaries.cliPath)) {
        copyFileSync(binaries.cliPath, path.join(nativeDestDir, 'ngx-license-enforcer.exe'));
      }
    }

    const sortedFiles = collectStagedFilesSorted(stagingDir);
    if (sortedFiles.length === 0) {
      throw new Error('Staging directory has no files to bundle.');
    }

    // 1. Pack staged files in exact Rust `NF02` archive framing + compute SHA3-256 per file
    const packChunks = [];
    const manifestFiles = [];
    let totalUncompressedBytes = 0;

    for (const item of sortedFiles) {
      const data = readFileSync(item.absPath);
      assertNoEmbeddedPrivateKeyContent(item.relPath, data);
      const size = data.length;
      totalUncompressedBytes += size;
      if (totalUncompressedBytes > MAX_UNPACKED_BYTES) {
        throw new Error('Bundle exceeds 512MB safety limit.');
      }
      const sha3256 = createHash('sha3-256').update(data).digest('hex');
      manifestFiles.push({ path: item.relPath, sha3256, size });

      const pathBytes = Buffer.from(item.relPath, 'utf8');
      if (pathBytes.length > 65535) {
        throw new Error(`Path length exceeds u16: "${item.relPath}".`);
      }
      const pathLenBuf = Buffer.alloc(2);
      pathLenBuf.writeUInt16LE(pathBytes.length, 0);
      const sizeBuf = Buffer.alloc(8);
      sizeBuf.writeBigUInt64LE(BigInt(size), 0);
      packChunks.push(PACK_ENTRY_MAGIC, pathLenBuf, pathBytes, sizeBuf, data);
    }

    const compressed = gzipSync(Buffer.concat(packChunks));

    // 2. Encrypt packed archive with HKDF-SHA3-256 + AES-256-GCM (16-byte tag), matching Rust `bundle.rs`
    const salt = randomBytes(32);
    const iv = randomBytes(12);
    const hkdfInfo = Buffer.from(`${DOMAIN_SEP_RUNTIME_BUNDLE}AES256GCM:${spec.projectId}:${spec.buildId}`, 'utf8');
    aesKey = Buffer.from(hkdfSync('sha3-256', sealSecret, salt, hkdfInfo, 32));
    const aad = Buffer.from(`${DOMAIN_SEP_RUNTIME_BUNDLE}${spec.projectId}|${spec.buildId}|${spec.version}`, 'utf8');

    const cipher = createCipheriv('aes-256-gcm', aesKey, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ciphertextSha3256 = createHash('sha3-256').update(ciphertext).digest('hex');

    const unsignedPayload = {
      schema: RUNTIME_BUNDLE_SCHEMA,
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      buildId: spec.buildId,
      builtAt: spec.builtAt,
      compression: 'gzip',
      encryption: 'aes-256-gcm',
      saltB64: salt.toString('base64'),
      ivB64: iv.toString('base64'),
      authTagB64: authTag.toString('base64'),
      ciphertextSha3256,
      fileCount: manifestFiles.length,
      totalUncompressedBytes,
      files: manifestFiles,
    };

    // 3. Request Triple-Hybrid PQC signature remotely from Central License Server (private key NEVER leaves server!)
    const remote = await options.signManifestRemote(unsignedPayload);
    const signedManifest = remote?.signedManifest;
    const vendorPublicKey = remote?.vendorPublicKey;
    if (!signedManifest?.payload || !signedManifest?.signatures || !vendorPublicKey) {
      throw new Error('Remote License Server returned an incomplete signed bundle manifest or public key.');
    }
    const sp = signedManifest.payload;
    const scalarMatches =
      sp.schema === unsignedPayload.schema &&
      sp.projectId === unsignedPayload.projectId &&
      sp.projectName === unsignedPayload.projectName &&
      sp.version === unsignedPayload.version &&
      sp.buildId === unsignedPayload.buildId &&
      sp.builtAt === unsignedPayload.builtAt &&
      sp.compression === unsignedPayload.compression &&
      sp.encryption === unsignedPayload.encryption &&
      sp.saltB64 === unsignedPayload.saltB64 &&
      sp.ivB64 === unsignedPayload.ivB64 &&
      sp.authTagB64 === unsignedPayload.authTagB64 &&
      sp.ciphertextSha3256 === unsignedPayload.ciphertextSha3256 &&
      sp.fileCount === unsignedPayload.fileCount &&
      sp.totalUncompressedBytes === unsignedPayload.totalUncompressedBytes &&
      typeof sp.signingKeyId === 'string' &&
      sp.signingKeyId.length > 0 &&
      Array.isArray(sp.files) &&
      sp.files.length === unsignedPayload.files.length;

    let filesMatch = scalarMatches;
    if (filesMatch) {
      for (let i = 0; i < unsignedPayload.files.length; i += 1) {
        const expected = unsignedPayload.files[i];
        const actual = sp.files[i];
        if (
          !actual ||
          actual.path !== expected.path ||
          actual.sha3256 !== expected.sha3256 ||
          actual.size !== expected.size
        ) {
          filesMatch = false;
          break;
        }
      }
    }
    if (!filesMatch) {
      throw new Error('Remote signed bundle manifest payload does not match locally encrypted payload and file hashes.');
    }

    // 4. Write `.ngxbundle` binary and verify immediately with compiled native Rust enforcer
    const manifestBytes = Buffer.from(JSON.stringify(signedManifest), 'utf8');
    if (manifestBytes.length > 32 * 1024 * 1024) {
      throw new Error('Signed bundle manifest exceeds 32MB safety cap.');
    }
    const manifestLenBuf = Buffer.alloc(4);
    manifestLenBuf.writeUInt32LE(manifestBytes.length, 0);

    const bundlePath = path.join(outputDir, spec.bundleFilename);
    const bundleBytes = Buffer.concat([
      Buffer.from(RUNTIME_BUNDLE_MAGIC, 'ascii'),
      manifestLenBuf,
      manifestBytes,
      ciphertext,
    ]);
    writeFileSync(bundlePath, bundleBytes);

    let rustVerify;
    try {
      rustVerify = enforcer.verifyRuntimeBundle(bundlePath, vendorPublicKey);
    } catch (verifyErr) {
      rmSync(bundlePath, { force: true });
      throw new Error(
        `Native Rust enforcer rejected remote-signed .ngxbundle: ${verifyErr?.message || 'signature verification failed'}`
      );
    }
    if (
      !rustVerify?.payload ||
      !rustVerify?.signatures ||
      rustVerify.payload.ciphertextSha3256 !== ciphertextSha3256
    ) {
      rmSync(bundlePath, { force: true });
      throw new Error('Native Rust enforcer returned mismatched bundle manifest verification.');
    }

    // 5. Assemble self-contained Native Windows Installer `.exe`
    const sealSecretB64 = sealSecret.toString('base64');
    const stubBytes = readFileSync(binaries.installerStubPath);
    const installerMeta = {
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      buildId: spec.buildId,
      publisher: spec.publisher,
      defaultInstallDirName: spec.defaultInstallDirName,
      sealSecretB64,
      vendorPublicKey,
    };
    const metaBytes = Buffer.from(JSON.stringify(installerMeta), 'utf8');

    const bundleOffset = stubBytes.length;
    const metaOffset = bundleOffset + bundleBytes.length;
    const trailer = buildInstallerTrailer(
      bundleOffset,
      bundleBytes.length,
      metaOffset,
      metaBytes.length,
      bundleBytes,
      metaBytes
    );

    const installerExePath = path.join(outputDir, spec.installerExeName);
    const finalExeBytes = Buffer.concat([stubBytes, bundleBytes, metaBytes, trailer]);
    writeFileSync(installerExePath, finalExeBytes);

    // 6. Stage native binaries alongside outputDir/native/ and generate WiX v4 `.wxs`
    const outNativeDir = path.join(outputDir, 'native');
    mkdirSync(outNativeDir, { recursive: true });
    if (binaries.addonPath && existsSync(binaries.addonPath)) {
      copyFileSync(
        binaries.addonPath,
        path.join(outNativeDir, 'ngx-license-enforcer.win32-x64-msvc.node')
      );
    }
    if (binaries.cliPath && existsSync(binaries.cliPath)) {
      copyFileSync(binaries.cliPath, path.join(outNativeDir, 'ngx-license-enforcer.exe'));
    }

    const wxsPath = path.join(outputDir, spec.wxsFilename);
    const wxsXml = generateWixV4Source({
      projectId: spec.projectId,
      projectName: spec.projectName,
      version: spec.version,
      publisher: spec.publisher,
      defaultInstallDirName: spec.defaultInstallDirName,
      bundleFilename: spec.bundleFilename,
    });
    writeFileSync(wxsPath, wxsXml, 'utf8');

    const installerSha256 = createHash('sha256').update(finalExeBytes).digest('hex');
    const bundleSha256 = createHash('sha256').update(bundleBytes).digest('hex');

    return {
      ok: true,
      spec,
      installerExePath,
      installerBytes: finalExeBytes.length,
      installerSha256,
      bundlePath,
      bundleBytes: bundleBytes.length,
      bundleSha256,
      wxsPath,
      signedManifest,
      vendorPublicKey,
      rustVerified: true,
    };
  } finally {
    sealSecret.fill(0);
    if (aesKey) aesKey.fill(0);
    rmSync(stagingDir, { recursive: true, force: true });
  }
}
