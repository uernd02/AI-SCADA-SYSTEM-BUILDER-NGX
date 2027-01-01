// Standalone Central License Authority Server Entrypoint (DB-Agnostic PostgreSQL/SQLite + Encrypted Hybrid PQC Vault).
// Layer Boundary: Process Composition Root (`license-server/server.mjs`).
// Run: node license-server/server.mjs (requires env vars documented in license-server/.env.example)

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLicenseRepositoryFromEnv } from './adapters/repositoryFactory.mjs';
import { createLocalKeyVaultAdapter } from './adapters/vault/localKeyVaultAdapter.mjs';
import { createLicenseAuthorityApp } from './index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Pure-Node BOM-safe `.env` auto-loader with prototype-pollution protection.
 * - Loads `license-server/.env` if present without ever overriding already-defined `process.env` vars.
 * - Rejects forbidden object prototype keys (`__proto__`, `constructor`, `prototype`).
 */
function loadDotEnvIfPresent(envFilePath) {
  if (!existsSync(envFilePath)) return;
  let raw = readFileSync(envFilePath, 'utf8');
  if (raw.charCodeAt(0) === 0xfeff) {
    raw = raw.slice(1);
  }
  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!key || FORBIDDEN_ENV_KEYS.has(key) || !VALID_ENV_KEY_RE.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

async function main() {
  loadDotEnvIfPresent(path.join(__dirname, '.env'));

  const adminApiToken = String(process.env.LICENSE_ADMIN_API_TOKEN || '').trim();
  const vaultMasterSecret = String(process.env.LICENSE_VAULT_MASTER_SECRET || '').trim();
  const vaultPath = String(
    process.env.LICENSE_VAULT_PATH || path.join(__dirname, 'private-vault', 'ngx-pqc-vault.enc.json')
  ).trim();
  const host = String(process.env.LICENSE_SERVER_HOST || '127.0.0.1').trim();
  const port = Number(process.env.LICENSE_SERVER_PORT || 8443);
  const trustProxy = String(process.env.LICENSE_TRUST_PROXY || 'false').toLowerCase() === 'true';
  const trustedProxies = String(process.env.LICENSE_TRUSTED_PROXIES || '127.0.0.1,::1')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const trustedProxyHops = Math.max(1, Number(process.env.LICENSE_TRUSTED_PROXY_HOPS || 1));

  if (adminApiToken.length < 32 || /change_me/i.test(adminApiToken)) {
    throw new Error('LICENSE_ADMIN_API_TOKEN must be a strong secret of at least 32 characters.');
  }
  if (vaultMasterSecret.length < 32 || /change_me/i.test(vaultMasterSecret)) {
    throw new Error('LICENSE_VAULT_MASTER_SECRET must be a strong secret of at least 32 characters.');
  }

  const { provider, repository, targetSummary } = await createLicenseRepositoryFromEnv(process.env, {
    baseDir: __dirname,
  });

  const keyVault = createLocalKeyVaultAdapter({
    vaultPath,
    masterSecret: vaultMasterSecret,
  });

  const app = await createLicenseAuthorityApp({
    repository,
    keyVault,
    adminApiToken,
    trustProxy,
    trustedProxies,
    trustedProxyHops,
  });

  const addr = await app.listen(port, host);
  console.log(
    `[NGX License Authority] Listening on http://${addr.address}:${addr.port} | DB Provider: ${provider} (${targetSummary}) | Active PQC Key: ${app.activeKeyId}`
  );

  const shutdown = async () => {
    console.log('[NGX License Authority] Shutting down gracefully...');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[NGX License Authority] Fatal startup error:', err?.message || err);
  process.exit(1);
});
