// Pure Domain Policy for Hardened Runtime Bundle & Windows Installer Packaging (Phase 2.3).
// ZERO I/O, ZERO external dependencies. Completely separate from `modules/_core/exportRuntimeZip.mjs`.

export const INSTALLER_TRAILER_MAGIC = 'NGXINST2';
export const INSTALLER_TRAILER_BYTES = 72;

const RESERVED_WIN_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

const FORBIDDEN_SECRET_PATTERNS = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.(?!example$)[^/]+$/i,
  /(^|\/)\.ngx-runtime-integrity\.json$/i,
  /\.ngxlic$/i,
  /(^|\/)license-vault\.sqlite(-wal|-shm)?$/i,
  /(^|\/)ngx-license-manager\.sqlite(-wal|-shm)?$/i,
  /(^|\/)ngx-license-manager\.key$/i,
  /(^|\/)standalone-runner\.sqlite(-wal|-shm)?$/i,
  /(^|\/)standalone-runner\.key$/i,
  /(^|\/)ngx-builder-auth\.sqlite(-wal|-shm)?$/i,
  /vendor-ed25519\.key(\.dpapi)?$/i,
  /\.dpapi$/i,
  /(^|\/)runtime\.sqlite(-wal|-shm)?$/i,
  /(^|\/)ask-ai\.sqlite(-wal|-shm)?$/i,
  /ngx-pqc-vault/i,
  /ngx-ai\.key$/i,
  /ask-ai-admin\.token$/i,
  /(^|\/)data\/private(\/|$)/i,
  /(^|\/)private-vault(\/|$)/i,
  /\.pem\.key$/i,
];

const FORBIDDEN_CONTENT_MARKERS = [
  '-----BEGIN PRIVATE KEY-----',
  '-----BEGIN ENCRYPTED PRIVATE KEY-----',
  '-----BEGIN RSA PRIVATE KEY-----',
  '-----BEGIN EC PRIVATE KEY-----',
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  '"mlDsa65PrivatePem"',
  '"slhDsaPrivatePem"',
  '"hqcPrivateB64"',
  '"ed25519PrivatePem"',
  '"x25519PrivatePem"',
  '"mlKemPrivatePem"',
];

export function sanitizeSlug(input, fallback = 'scada-project') {
  const cleaned = String(input || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned;
}

export function validateBundleRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('Bundle entry path must be a non-empty string.');
  }
  const norm = relPath.replace(/\\/g, '/');
  if (
    norm.length > 512 ||
    norm.startsWith('/') ||
    norm.endsWith('/') ||
    /[\x00-\x1f\x7f<>:"|?*]/.test(norm)
  ) {
    throw new Error(`Unsafe bundle path "${relPath}".`);
  }
  const segments = norm.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Path traversal or empty segment in bundle path "${relPath}".`);
    }
    // NTFS silently strips trailing dots and spaces — reject to prevent secret-filter bypass!
    if (seg.endsWith('.') || seg.endsWith(' ') || seg.startsWith(' ')) {
      throw new Error(`Leading/trailing space or trailing dot forbidden in bundle path "${relPath}".`);
    }
    const stem = seg.split('.')[0].trim().toLowerCase();
    if (RESERVED_WIN_NAMES.has(stem)) {
      throw new Error(`Reserved Windows device name in bundle path "${relPath}".`);
    }
  }
  for (const re of FORBIDDEN_SECRET_PATTERNS) {
    if (re.test(norm)) {
      throw new Error(
        `Security policy violation: forbidden secret or active license file "${norm}" cannot be packaged into a hardened installer.`
      );
    }
  }
  return norm;
}

const COMPILED_BINARY_SCAN_SKIP_EXTS = new Set([
  '.node', '.exe', '.dll', '.so', '.dylib', '.wasm', '.ngxdriver',
  '.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff', '.woff2', '.glb',
]);

export function assertNoEmbeddedPrivateKeyContent(relPath, contentBuffer) {
  if (!Buffer.isBuffer(contentBuffer) || contentBuffer.length === 0) return;
  const lowerPath = String(relPath || '').toLowerCase();
  const dotIdx = lowerPath.lastIndexOf('.');
  if (dotIdx !== -1 && COMPILED_BINARY_SCAN_SKIP_EXTS.has(lowerPath.slice(dotIdx))) {
    return;
  }
  const CHUNK_BYTES = 2 * 1024 * 1024;
  const OVERLAP_BYTES = 256;
  for (let offset = 0; offset < contentBuffer.length; offset += CHUNK_BYTES) {
    const end = Math.min(contentBuffer.length, offset + CHUNK_BYTES + OVERLAP_BYTES);
    const sample = contentBuffer.subarray(offset, end).toString('utf8');
    for (const marker of FORBIDDEN_CONTENT_MARKERS) {
      if (sample.includes(marker)) {
        throw new Error(
          `Security policy violation: private key material detected inside "${relPath}". Private keys must NEVER be bundled in a client installer.`
        );
      }
    }
    if (end >= contentBuffer.length) break;
  }
}

export function normalizeInstallerBuildSpec(raw = {}) {
  const projectId = String(raw.projectId || '').trim();
  const projectName = String(raw.projectName || '').trim();
  if (!projectId) throw new Error('projectId is required to build a hardened installer.');
  if (!projectName) throw new Error('projectName is required to build a hardened installer.');

  const version = String(raw.version || '1.0.0').trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) {
    throw new Error(`Invalid semantic version "${version}".`);
  }

  const publisher = String(raw.publisher || 'MERGE AI SCADA Systems').trim().slice(0, 128);
  const buildId = String(raw.buildId || `bld_${Date.now()}`).trim().slice(0, 128);
  const builtAt = raw.builtAt ? new Date(raw.builtAt).toISOString() : new Date().toISOString();
  const slug = sanitizeSlug(projectName, sanitizeSlug(projectId, 'scada-runtime'));

  return {
    projectId,
    projectName,
    version,
    publisher,
    buildId,
    builtAt,
    slug,
    defaultInstallDirName: `${slug}`,
    installerExeName: `MERGE-SCADA-${slug}-Setup.exe`,
    bundleFilename: `MERGE-SCADA-${slug}.ngxbundle`,
    wxsFilename: `MERGE-SCADA-${slug}.wxs`,
    msiFilename: `MERGE-SCADA-${slug}-Setup.msi`,
  };
}
