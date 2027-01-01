// Pure Application Service for Mother System Enterprise License Manager (Phase 3).
// ZERO direct `node:fs`, `node:os`, or concrete packaging imports — delegates all I/O strictly to injected Ports!
//
// Orchestrates:
//   3.1 Admin Installment License Key Module (Customer/Project register, Primary+Standby seat config,
//       Base Tag Limit, Seat Status, RMA Seat Deactivation, License Revocation, Audit Chain Verify)
//   3.2 Top-Bar Unlock Tag Limit (+N Extra Tags + PO/Note -> Hybrid PQ Signed Quota Key synced to Neon DB)
//   3.3 Separate Hardened Windows Installer Export Action (alongside untouched ZIP export;
//       zero active license bundled; Vendor Private Key 100% isolated in Central License Server!)

import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  assertNoPrototypePollution,
  extractNormalizedOrigin,
  maskSecretToken,
  normalizeInstallerExportRequest,
  normalizeLicenseServerUrl,
  requireBuildIdParam,
  requireProjectId,
  requireUuidParam,
  VALID_ARTIFACTS,
  validateAdminBearerToken,
} from '../domain/contracts.mjs';
import { assertHardenedInstallerPort } from '../ports/hardenedInstallerPort.mjs';
import { assertLicenseAuthorityClientPort } from '../ports/licenseAuthorityClientPort.mjs';
import { assertLicenseManagerRepositoryPort } from '../ports/licenseManagerRepositoryPort.mjs';

export function createLicenseManagerService({
  repository,
  licenseClient,
  hardenedInstaller,
  getProjectMeta,
  listLocalProjects = null,
  exportRunnableZip,
  env = process.env,
  onAudit = null,
}) {
  assertLicenseManagerRepositoryPort(repository);
  assertLicenseAuthorityClientPort(licenseClient);
  assertHardenedInstallerPort(hardenedInstaller);
  if (typeof getProjectMeta !== 'function') {
    throw new Error('createLicenseManagerService requires getProjectMeta().');
  }
  if (typeof exportRunnableZip !== 'function') {
    throw new Error('createLicenseManagerService requires exportRunnableZip().');
  }

  let exportInFlight = false;

  function emitAudit(action, detail) {
    if (typeof onAudit !== 'function') return;
    try {
      onAudit(action, String(detail || '').slice(0, 500));
    } catch {
      // Never break business operation if audit hook throws
    }
  }

  function resolveValidatedEnvUrl(rawEnvUrl, allowInsecureHttp) {
    if (typeof rawEnvUrl !== 'string' || !rawEnvUrl.trim()) return '';
    try {
      return normalizeLicenseServerUrl(rawEnvUrl, { allowInsecureHttp });
    } catch {
      return '';
    }
  }

  function resolveEffectiveConnectionConfig() {
    const stored = repository.getStoredConfig();
    const envAllowHttp = String(env?.NGX_LICENSE_ALLOW_INSECURE_HTTP || '').trim().toLowerCase() === 'true';
    const envUrl = resolveValidatedEnvUrl(env?.NGX_LICENSE_SERVER_URL, envAllowHttp);
    const envToken = typeof env?.NGX_LICENSE_ADMIN_TOKEN === 'string' ? env.NGX_LICENSE_ADMIN_TOKEN.trim() : '';

    const url = stored?.licenseServerUrl || envUrl || '';
    // Never pair an env token with a DB URL from a different origin!
    const storedHasUrl = Boolean(stored?.licenseServerUrl);
    const sameOriginAsEnv = storedHasUrl && envUrl && extractNormalizedOrigin(stored.licenseServerUrl) === extractNormalizedOrigin(envUrl);
    const token = stored?.adminApiToken || (!storedHasUrl || sameOriginAsEnv ? envToken : '') || '';
    const allowInsecureHttp = storedHasUrl ? stored.allowInsecureHttp : envAllowHttp;

    return {
      licenseServerUrl: url,
      adminApiToken: token,
      allowInsecureHttp,
      source: storedHasUrl ? 'sqlite' : (envUrl ? 'env' : 'unconfigured'),
      tokenSource: stored?.adminApiToken ? 'sqlite' : (token ? 'env' : 'unconfigured'),
      tokenMasked: stored?.adminApiToken
        ? (stored.tokenMasked || maskSecretToken(stored.adminApiToken))
        : (token ? maskSecretToken(token) : ''),
      tokenUpdatedAt: stored?.tokenUpdatedAt || null,
      updatedBy: stored?.updatedBy || '',
      updatedAt: stored?.updatedAt || null,
      decryptError: Boolean(stored?.decryptError),
    };
  }

  function getConfigSafe() {
    const eff = resolveEffectiveConnectionConfig();
    return {
      configured: Boolean(eff.licenseServerUrl && eff.adminApiToken),
      licenseServerUrl: eff.licenseServerUrl,
      allowInsecureHttp: eff.allowInsecureHttp,
      tokenConfigured: Boolean(eff.adminApiToken),
      tokenMasked: eff.tokenMasked,
      source: eff.source,
      tokenSource: eff.tokenSource,
      tokenUpdatedAt: eff.tokenUpdatedAt,
      updatedBy: eff.updatedBy,
      updatedAt: eff.updatedAt,
      decryptError: eff.decryptError,
      nativeBinaries: hardenedInstaller.getNativeBinariesStatus(),
    };
  }

  function saveConfig(rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'config');
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw createHttpError(400, 'Config payload must be a JSON object.', { code: 'INVALID_BODY' });
    }
    const allowInsecureHttp = Boolean(rawInput.allowInsecureHttp);
    const licenseServerUrl = normalizeLicenseServerUrl(rawInput.licenseServerUrl, { allowInsecureHttp });
    const clearToken = Boolean(rawInput.clearToken);

    let adminApiToken = null;
    let tokenMasked = null;
    if (
      !clearToken &&
      rawInput.adminApiToken !== undefined &&
      rawInput.adminApiToken !== null &&
      String(rawInput.adminApiToken).trim() !== ''
    ) {
      adminApiToken = validateAdminBearerToken(rawInput.adminApiToken);
      tokenMasked = maskSecretToken(adminApiToken);
    }

    // Security control (anti-exfiltration): NEVER carry an existing write-only token across a server origin change!
    const existing = repository.getStoredConfig();
    if (existing?.licenseServerUrl && existing?.adminApiToken && !adminApiToken && !clearToken) {
      const prevOrigin = extractNormalizedOrigin(existing.licenseServerUrl);
      const nextOrigin = extractNormalizedOrigin(licenseServerUrl);
      if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
        throw createHttpError(
          400,
          'Changing License Server origin requires providing a new adminApiToken (or clearToken: true) to prevent token leakage.',
          { code: 'TOKEN_REQUIRED_FOR_NEW_ORIGIN' }
        );
      }
    }

    repository.saveConfig({
      licenseServerUrl,
      allowInsecureHttp,
      adminApiToken,
      tokenMasked,
      clearToken,
      actor,
      nowIso: new Date().toISOString(),
    });

    emitAudit(
      'LICENSE_SERVER_CONFIG_UPDATED',
      `actor=${actor} url=${licenseServerUrl} tokenUpdated=${Boolean(adminApiToken || clearToken)}`
    );
    return getConfigSafe();
  }

  async function testConnection(rawOverride = null, actor = 'admin') {
    let connectionOverride = null;
    let tokenSkippedDueToOriginChange = false;
    const eff = resolveEffectiveConnectionConfig();

    if (rawOverride && typeof rawOverride === 'object' && !Array.isArray(rawOverride) && rawOverride.licenseServerUrl) {
      assertNoPrototypePollution(rawOverride, 'connectionTest');
      const allowInsecureHttp = Boolean(rawOverride.allowInsecureHttp);
      const url = normalizeLicenseServerUrl(rawOverride.licenseServerUrl, { allowInsecureHttp });
      const explicitToken = rawOverride.adminApiToken && String(rawOverride.adminApiToken).trim()
        ? validateAdminBearerToken(rawOverride.adminApiToken)
        : '';

      // Security control (anti-exfiltration): ONLY reuse stored/env write-only token if testing the EXACT same origin!
      const sameOrigin = Boolean(
        eff.licenseServerUrl &&
        extractNormalizedOrigin(url) === extractNormalizedOrigin(eff.licenseServerUrl)
      );
      let effectiveTestToken = '';
      if (explicitToken) {
        effectiveTestToken = explicitToken;
      } else if (sameOrigin && eff.adminApiToken) {
        effectiveTestToken = eff.adminApiToken;
      } else if (eff.adminApiToken) {
        tokenSkippedDueToOriginChange = true;
      }

      connectionOverride = { licenseServerUrl: url, adminApiToken: effectiveTestToken, allowInsecureHttp };
    }

    const [health, publicKeys] = await Promise.all([
      licenseClient.getHealth({ connectionOverride }),
      licenseClient.getPublicKeys({ connectionOverride }),
    ]);

    let adminAuthVerified = false;
    let adminAuthError = null;
    const activeCfg = connectionOverride || eff;
    if (activeCfg.adminApiToken) {
      try {
        await licenseClient.listCustomers(actor, { connectionOverride });
        adminAuthVerified = true;
      } catch (err) {
        adminAuthVerified = false;
        adminAuthError = err?.message || 'Admin authentication failed.';
      }
    } else if (tokenSkippedDueToOriginChange) {
      adminAuthError = 'Provide an explicit Admin Bearer Token to test authentication against a different server origin.';
    } else {
      adminAuthError = 'Admin Bearer Token is not configured.';
    }

    return {
      ok: true,
      reachable: true,
      service: health.service || 'ngx-scada-license-authority',
      status: health.status || 'healthy',
      serverUtc: health.serverUtc || null,
      activeKeyId: publicKeys.activeKeyId || null,
      publicKeysCount: Array.isArray(publicKeys.keys) ? publicKeys.keys.length : 0,
      adminAuthVerified,
      adminAuthError,
    };
  }

  async function getPublicKeys() {
    return licenseClient.getPublicKeys();
  }

  async function listCustomers(actor) {
    return licenseClient.listCustomers(actor);
  }

  async function createCustomer(rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'customer');
    const res = await licenseClient.createCustomer(rawInput, actor);
    emitAudit('LICENSE_CUSTOMER_CREATED', `actor=${actor} customer=${res?.customer?.customerCode || ''}`);
    return res;
  }

  async function registerProject(rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'project');
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw createHttpError(400, 'Project payload must be a JSON object.', { code: 'INVALID_BODY' });
    }
    const projectId = requireProjectId(rawInput.projectId);
    let localMeta = null;
    try {
      localMeta = getProjectMeta(projectId);
    } catch {
      localMeta = null;
    }

    const rawDefaultTagLimit = rawInput.defaultTagLimit ?? localMeta?.tagLimit;
    const defaultTagLimit = Number(rawDefaultTagLimit);
    if (!Number.isInteger(defaultTagLimit) || defaultTagLimit <= 0 || defaultTagLimit > 1_000_000) {
      throw createHttpError(
        400,
        'defaultTagLimit must be a positive integer (1..1000000), supplied explicitly or configured on the local project.',
        { code: 'DEFAULT_TAG_LIMIT_REQUIRED' }
      );
    }

    const payload = {
      projectId,
      customerId: rawInput.customerId,
      projectName: String(rawInput.projectName || localMeta?.name || projectId).trim(),
      description: rawInput.description !== undefined
        ? String(rawInput.description)
        : String(localMeta?.description || ''),
      defaultTagLimit,
      latestBuildId: rawInput.latestBuildId || undefined,
      latestBuildSha256: rawInput.latestBuildSha256 || undefined,
    };

    const res = await licenseClient.registerProject(payload, actor);
    emitAudit('LICENSE_PROJECT_REGISTERED', `actor=${actor} projectId=${projectId} defaultTagLimit=${payload.defaultTagLimit}`);
    return res;
  }

  async function getProject(projectId, actor) {
    const pid = requireProjectId(projectId);
    return licenseClient.getProject(pid, actor);
  }

  async function listLicenses(filter = {}, actor = 'admin') {
    const cleanFilter = {};
    if (filter.customerId) cleanFilter.customerId = requireUuidParam(filter.customerId, 'customerId');
    if (filter.projectId) cleanFilter.projectId = requireProjectId(filter.projectId);
    return licenseClient.listLicenses(cleanFilter, actor);
  }

  async function getLicenseDetails(licenseId, actor) {
    const id = requireUuidParam(licenseId, 'licenseId');
    return licenseClient.getLicenseDetails(id, actor);
  }

  async function issueInstallLicense(rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'installLicense');
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw createHttpError(400, 'Install license payload must be a JSON object.', { code: 'INVALID_BODY' });
    }
    const payload = { ...rawInput, issuedBy: actor };
    const res = await licenseClient.issueInstallLicense(payload, actor);
    emitAudit(
      'INSTALL_LICENSE_ISSUED',
      `actor=${actor} licenseId=${res?.license?.licenseId || ''} projectId=${res?.license?.projectId || ''} seats=${res?.license?.maxSeats || ''} baseTags=${res?.license?.baseTagLimit || ''}`
    );
    return res;
  }

  async function revokeLicense(licenseId, rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'revokeLicense');
    const id = requireUuidParam(licenseId, 'licenseId');
    const reason = typeof rawInput?.reason === 'string' ? rawInput.reason.trim().slice(0, 500) : 'Admin revocation';
    const res = await licenseClient.revokeLicense(id, { reason }, actor);
    emitAudit('INSTALL_LICENSE_REVOKED', `actor=${actor} licenseId=${id} reason=${reason}`);
    return res;
  }

  async function deactivateSeat(activationId, rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'deactivateSeat');
    const id = requireUuidParam(activationId, 'activationId');
    const reason = typeof rawInput?.reason === 'string' && rawInput.reason.trim()
      ? rawInput.reason.trim()
      : 'rma_replaced';
    const note = typeof rawInput?.note === 'string' ? rawInput.note.trim().slice(0, 400) : '';
    const res = await licenseClient.deactivateSeat(id, { reason, note }, actor);
    emitAudit('LICENSE_SEAT_DEACTIVATED', `actor=${actor} activationId=${id} reason=${reason}`);
    return res;
  }

  async function issueTagLimitUnlock(licenseId, rawInput, actor) {
    assertNoPrototypePollution(rawInput, 'issueTagLimitUnlock');
    const id = requireUuidParam(licenseId, 'licenseId');
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw createHttpError(400, 'Tag unlock payload must be a JSON object.', { code: 'INVALID_BODY' });
    }
    const payload = {
      deltaTags: Number(rawInput.deltaTags),
      scope: rawInput.scope || 'license_all_seats',
      targetActivationId: rawInput.targetActivationId || null,
      poNumber: typeof rawInput.poNumber === 'string' ? rawInput.poNumber.trim() : '',
      note: typeof rawInput.note === 'string' ? rawInput.note.trim() : '',
      expiresAt: rawInput.expiresAt || null,
      issuedBy: actor,
    };
    const res = await licenseClient.issueTagLimitUnlock(id, payload, actor);
    emitAudit(
      'TAG_LIMIT_UNLOCK_ISSUED',
      `actor=${actor} licenseId=${id} grantId=${res?.unlock?.grantId || ''} delta=+${payload.deltaTags} po=${payload.poNumber}`
    );
    return res;
  }

  async function verifyAuditIntegrity(query, actor) {
    return licenseClient.verifyAuditIntegrity(query, actor);
  }

  function listLocalProjectSummaries() {
    if (typeof listLocalProjects !== 'function') return [];
    try {
      const items = listLocalProjects();
      return (Array.isArray(items) ? items : []).map((p) => ({
        id: String(p.id || ''),
        name: String(p.name || p.id || ''),
        type: String(p.type || 'SCADA'),
        tagLimit: p.tagLimit ?? p.tag_limit ?? null,
      })).filter((p) => p.id);
    } catch {
      return [];
    }
  }

  function listInstallerBuilds({ projectId = null, limit = 50 } = {}) {
    const pid = projectId ? requireProjectId(projectId) : null;
    return repository.listInstallerBuilds({ projectId: pid, limit }).map((b) => {
      const { artifactDir: _hiddenDir, ...publicBuild } = b;
      return {
        ...publicBuild,
        downloads: {
          exe: `/api/license-manager/installer/builds/${encodeURIComponent(b.buildId)}/download?artifact=exe`,
          bundle: `/api/license-manager/installer/builds/${encodeURIComponent(b.buildId)}/download?artifact=bundle`,
          wxs: `/api/license-manager/installer/builds/${encodeURIComponent(b.buildId)}/download?artifact=wxs`,
        },
      };
    });
  }

  /**
   * 3.3 Separate Hardened Windows Installer Export Action.
   * - Completely separate from untouched ZIP export (`exportRuntimeZip.mjs` is invoked read-only).
   * - ZERO active licenses (`.ngxlic`) or `.env` secrets bundled.
   * - Vendor PQC Private Key remains 100% isolated inside the Central License Server!
   * - Snapshots connection config once and asserts key fingerprint consistency across calls.
   */
  async function exportHardenedInstaller(rawInput, actor) {
    const req = normalizeInstallerExportRequest(rawInput);
    const project = getProjectMeta(req.projectId);
    if (!project) {
      throw createHttpError(404, `Project "${req.projectId}" not found.`, { code: 'PROJECT_NOT_FOUND' });
    }

    if (exportInFlight) {
      throw createHttpError(409, 'Another Hardened Installer build is already in progress. Please wait.', {
        code: 'INSTALLER_EXPORT_BUSY',
      });
    }

    exportInFlight = true;
    try {
      // Snapshot effective connection config once for atomic consistency across getPublicKeys + signRuntimeBundle
      const connSnapshot = resolveEffectiveConnectionConfig();
      if (!connSnapshot.licenseServerUrl || !connSnapshot.adminApiToken) {
        throw createHttpError(
          503,
          'Central License Server URL and Admin Bearer Token must be configured before exporting a Hardened Installer.',
          { code: 'LICENSE_SERVER_NOT_CONFIGURED' }
        );
      }

      // 1. Fetch active PQC public key bundle from License Server
      const pubKeysRes = await licenseClient.getPublicKeys({ connectionOverride: connSnapshot });
      const activeKey = Array.isArray(pubKeysRes?.keys)
        ? pubKeysRes.keys.find((k) => k.keyId === pubKeysRes.activeKeyId) || pubKeysRes.keys[0]
        : null;
      if (!activeKey || !activeKey.publicFingerprint) {
        throw createHttpError(502, 'Central License Server did not return an active PQC public key bundle.', {
          code: 'LICENSE_SERVER_NO_ACTIVE_KEY',
        });
      }

      // 2. Build runtime payload via existing untouched ZIP exporter (read-only, skipArchive=true)
      const exportedZip = await exportRunnableZip({
        projectId: req.projectId,
        exportMode: req.exportMode,
        includeCatalog: req.includeCatalog,
        skipArchive: true,
      });

      // Decouple client-facing activation authority URL from Mother System's internal/local admin URL.
      // ZERO database strings, credentials, or active licenses are ever embedded in runtimePolicy.
      const effectiveClientAuthorityUrl = req.clientActivationUrl || connSnapshot.licenseServerUrl;

      const runtimePolicy = {
        schema: 'ngx.scada.runtime_license_policy.v1',
        projectId: String(project.id || req.projectId),
        projectName: String(project.name || req.projectId),
        version: req.version,
        requireActivation: true,
        activeLicenseBundled: false,
        allowOfflineForeverAfterActivation: true,
        licenseAuthorityUrlHint: effectiveClientAuthorityUrl,
        allowCustomAuthorityUrl: req.allowCustomAuthorityUrl,
        allowInsecureHttp: req.allowInsecureHttp,
        vendorPublicKey: {
          keyId: activeKey.keyId,
          suiteName: activeKey.suiteName,
          publicFingerprint: activeKey.publicFingerprint,
          ed25519PublicPem: activeKey.ed25519PublicPem,
          mlDsa65PublicPem: activeKey.mlDsa65PublicPem,
          slhDsaPublicPem: activeKey.slhDsaPublicPem,
          x25519PublicPem: activeKey.x25519PublicPem,
          mlKemPublicPem: activeKey.mlKemPublicPem,
          hqcPublicB64: activeKey.hqcPublicB64 || null,
        },
        builtAt: new Date().toISOString(),
      };

      // 3. Delegate staging, scrubbing, remote PQC signing, Rust verification & .EXE assembly to Port Adapter
      const buildRes = await hardenedInstaller.buildHardenedInstallerFromZip({
        projectId: String(project.id || req.projectId),
        projectName: String(project.name || req.projectId),
        version: req.version,
        publisher: req.publisher,
        includeNativeEnforcer: req.includeNativeEnforcer,
        zipBuffer: exportedZip.zipBuffer,
        runtimePolicy,
        signManifestRemote: async (unsignedPayload) => {
          const signed = await licenseClient.signRuntimeBundle(unsignedPayload, actor, {
            connectionOverride: connSnapshot,
          });
          // Assert signing key matches the public key embedded in config/runtime-license-policy.json!
          if (
            !signed?.vendorPublicKey?.publicFingerprint ||
            signed.vendorPublicKey.publicFingerprint !== activeKey.publicFingerprint ||
            signed.vendorPublicKey.keyId !== activeKey.keyId
          ) {
            throw createHttpError(
              409,
              'Central License Server active signing key rotated mid-export. Please retry Hardened Installer export.',
              { code: 'SIGNING_KEY_ROTATED_MID_EXPORT' }
            );
          }
          return {
            signedManifest: signed.signedManifest,
            vendorPublicKey: signed.vendorPublicKey,
          };
        },
      });

      const savedRecord = repository.recordInstallerBuild({
        buildId: buildRes.spec.buildId,
        projectId: buildRes.spec.projectId,
        projectName: buildRes.spec.projectName,
        version: buildRes.spec.version,
        publisher: buildRes.spec.publisher,
        exportMode: req.exportMode,
        signingKeyId: buildRes.signedManifest?.payload?.signingKeyId || activeKey.keyId,
        fileCount: buildRes.signedManifest?.payload?.fileCount || 0,
        installerFilename: buildRes.spec.installerExeName,
        installerBytes: buildRes.installerBytes,
        installerSha256: buildRes.installerSha256,
        bundleFilename: buildRes.spec.bundleFilename,
        bundleBytes: buildRes.bundleBytes,
        bundleSha256: buildRes.bundleSha256,
        wxsFilename: buildRes.spec.wxsFilename,
        artifactDir: buildRes.outputDir,
        rustVerified: Boolean(buildRes.rustVerified),
        builtBy: actor,
        builtAt: buildRes.spec.builtAt,
      });

      emitAudit(
        'HARDENED_INSTALLER_EXPORTED',
        `actor=${actor} projectId=${savedRecord.projectId} buildId=${savedRecord.buildId} signingKeyId=${savedRecord.signingKeyId} sha256=${savedRecord.installerSha256.slice(0, 16)}`
      );

      const { artifactDir: _hiddenDir, ...publicBuild } = savedRecord;
      return {
        ok: true,
        build: {
          ...publicBuild,
          activeLicenseBundled: false,
          privateKeyIsolatedOnLicenseServer: true,
          downloads: {
            exe: `/api/license-manager/installer/builds/${encodeURIComponent(savedRecord.buildId)}/download?artifact=exe`,
            bundle: `/api/license-manager/installer/builds/${encodeURIComponent(savedRecord.buildId)}/download?artifact=bundle`,
            wxs: `/api/license-manager/installer/builds/${encodeURIComponent(savedRecord.buildId)}/download?artifact=wxs`,
          },
        },
      };
    } finally {
      exportInFlight = false;
    }
  }

  function resolveArtifactDownload(buildId, artifactType = 'exe') {
    const cleanBuildId = requireBuildIdParam(buildId);
    const cleanArtifact = String(artifactType || 'exe').trim().toLowerCase();
    if (!VALID_ARTIFACTS.has(cleanArtifact)) {
      throw createHttpError(400, 'artifact query parameter must be "exe", "bundle", or "wxs".', {
        code: 'INVALID_ARTIFACT',
      });
    }

    const record = repository.getInstallerBuild(cleanBuildId);
    if (!record) {
      throw createHttpError(404, `Hardened installer build "${cleanBuildId}" not found.`, {
        code: 'BUILD_NOT_FOUND',
      });
    }

    let filename;
    let contentType;
    if (cleanArtifact === 'exe') {
      filename = record.installerFilename;
      contentType = 'application/vnd.microsoft.portable-executable';
    } else if (cleanArtifact === 'bundle') {
      filename = record.bundleFilename;
      contentType = 'application/octet-stream';
    } else {
      filename = record.wxsFilename;
      contentType = 'application/xml; charset=utf-8';
    }

    const resolvedFile = hardenedInstaller.resolveArtifactFile({ buildId: cleanBuildId, filename });

    return {
      buildId: cleanBuildId,
      artifact: cleanArtifact,
      filename,
      contentType,
      filePath: resolvedFile.filePath,
      size: resolvedFile.size,
      sha256: cleanArtifact === 'exe'
        ? record.installerSha256
        : (cleanArtifact === 'bundle' ? record.bundleSha256 : ''),
    };
  }

  return Object.freeze({
    resolveEffectiveConnectionConfig,
    getConfigSafe,
    saveConfig,
    testConnection,
    getPublicKeys,
    listCustomers,
    createCustomer,
    registerProject,
    getProject,
    listLicenses,
    getLicenseDetails,
    issueInstallLicense,
    revokeLicense,
    deactivateSeat,
    issueTagLimitUnlock,
    verifyAuditIntegrity,
    listLocalProjectSummaries,
    listInstallerBuilds,
    exportHardenedInstaller,
    resolveArtifactDownload,
  });
}
