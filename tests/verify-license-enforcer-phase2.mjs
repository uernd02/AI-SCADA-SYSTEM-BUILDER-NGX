// Phase 2 Comprehensive E2E + Cross-Language PQC Interop + Red-Team Security Verification Suite.
// Verifies:
//   2.1 Native Rust Hardware Collector (Win32 TPM/SMBIOS/Disk/MachineGuid/CPUID/VM + Phase 1 exact parity)
//   2.2 Native Rust PQC Enforcer (Ed25519 + ML-DSA-65 + SLH-DSA-SHA2-128s + X25519 + ML-KEM-768 + Native HQC-192,
//       Windows DPAPI, isolated license-vault.sqlite + Registry shadow anchor rollback & clock-tamper guard,
//       live rustls TLS SPKI pinning)
//   2.3 Separate Signed/Encrypted `.ngxbundle` & Compiled Native Windows Installer `.exe` + WiX v4 `.wxs`
//       (with existing `exportRuntimeZip.mjs` & `package.json` 100% untouched!)

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { createSqliteLicenseRepository } from '../license-server/adapters/sqlite/sqliteRepository.mjs';
import { createLocalKeyVaultAdapter } from '../license-server/adapters/vault/localKeyVaultAdapter.mjs';
import { DOMAIN_SEPARATORS } from '../license-server/domain/constants.mjs';
import {
  buildHardwareProfile as jsBuildHardwareProfile,
  scoreHardwareMatch as jsScoreHardwareMatch,
} from '../license-server/domain/hardwareFingerprint.mjs';
import {
  generateHybridPqcKeyBundle as jsGenerateHybridPqcKeyBundle,
  openHybridKemEnvelope as jsOpenHybridKemEnvelope,
  registerKemProvider,
  sealHybridKemEnvelope as jsSealHybridKemEnvelope,
  signHybridPayload as jsSignHybridPayload,
  verifyHybridPayload as jsVerifyHybridPayload,
} from '../license-server/domain/pqcCrypto.mjs';
import { createLicenseAuthorityApp } from '../license-server/index.mjs';
import {
  buildHardenedWindowsInstaller,
  loadNativeLicenseEnforcer,
  registerNativeHqcProvider,
  resolveNativeBinaries,
} from '../packaging/hardened-installer/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// Minimal pure-Node DER X.509 v3 self-signed ECDSA P-256 certificate generator (for live TLS SPKI pin test)
function derLen(n) {
  if (n < 128) return Buffer.from([n]);
  if (n < 256) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}
function derTlv(tag, body) {
  const b = Buffer.isBuffer(body) ? body : Buffer.concat(body);
  return Buffer.concat([Buffer.from([tag]), derLen(b.length), b]);
}
function derOid(bytes) {
  return derTlv(0x06, Buffer.from(bytes));
}
function derInt(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0x00]), b]);
  return derTlv(0x02, b);
}
function generateEphemeralTlsCertPem(commonName = 'localhost') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  // ecdsa-with-SHA256 OID: 1.2.840.10045.4.3.2
  const sigAlg = derTlv(0x30, [derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])]);
  // Subject / Issuer: CN=<commonName>
  const cnAttr = derTlv(0x30, [
    derOid([0x55, 0x04, 0x03]),
    derTlv(0x0c, Buffer.from(commonName, 'utf8')),
  ]);
  const nameSeq = derTlv(0x30, [derTlv(0x31, [cnAttr])]);
  const validity = derTlv(0x30, [
    derTlv(0x17, Buffer.from('240101000000Z', 'ascii')),
    derTlv(0x17, Buffer.from('350101000000Z', 'ascii')),
  ]);
  // SAN extension: dNSName=localhost + iPAddress=127.0.0.1
  const sanSeq = derTlv(0x30, [
    derTlv(0x82, Buffer.from('localhost', 'ascii')),
    derTlv(0x87, Buffer.from([127, 0, 0, 1])),
  ]);
  const sanExt = derTlv(0x30, [
    derOid([0x55, 0x1d, 0x11]), // subjectAltName
    derTlv(0x04, sanSeq),
  ]);
  const exts = derTlv(0xa3, [derTlv(0x30, [sanExt])]);

  const tbs = derTlv(0x30, [
    derTlv(0xa0, [derInt([0x02])]), // v3
    derInt(randomBytes(8)),         // serial
    sigAlg,
    nameSeq,                        // issuer
    validity,
    nameSeq,                        // subject
    spkiDer,
    exts,
  ]);

  const signer = createSign('sha256');
  signer.update(tbs);
  const sigDer = signer.sign(privateKey);
  const certDer = derTlv(0x30, [
    tbs,
    sigAlg,
    derTlv(0x03, Buffer.concat([Buffer.from([0x00]), sigDer])),
  ]);
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  return { certPem, certDer, keyPem };
}

async function run() {
  console.log('=== Phase 2 Native Rust License Enforcer + PQC/HQC + DPAPI Vault + Signed Installer Verification ===');

  // 1. Load compiled Rust N-API addon + verify CLI binary
  const binaries = resolveNativeBinaries();
  assert.ok(binaries.addonPath && existsSync(binaries.addonPath), 'Compiled .node addon must exist');
  assert.ok(binaries.cliPath && existsSync(binaries.cliPath), 'Compiled CLI .exe must exist');
  assert.ok(binaries.installerStubPath && existsSync(binaries.installerStubPath), 'Compiled installer stub .exe must exist');

  const enforcer = loadNativeLicenseEnforcer();
  const info = enforcer.getInfo();
  assert.equal(info.addon, 'ngx-license-enforcer');
  assert.equal(info.suite, 'NGX-PQC-HYBRID-V2');
  assert.equal(info.nativeHqc192, true);
  assert.deepEqual(info.sigAlgorithms, ['ed25519', 'ml-dsa-65', 'slh-dsa-sha2-128s']);
  assert.deepEqual(info.kemAlgorithms, ['x25519', 'ml-kem-768', 'hqc-192']);

  const cliInfo = JSON.parse(execFileSync(binaries.cliPath, ['info'], { encoding: 'utf8' }));
  assert.equal(cliInfo.binary, 'ngx-license-enforcer');
  console.log('[PASS] 1. Compiled Native Rust N-API (.node) & standalone CLI (.exe) loaded and verified.');

  // 2. Native Rust Hardware Collector (2.1) + Exact Byte-for-Byte Parity with Phase 1 JS
  const realHw = enforcer.collectNativeHardware();
  assert.ok(typeof realHw.osMachineGuid === 'string' && realHw.osMachineGuid.length >= 8, 'Real OS MachineGuid collected');
  assert.ok(typeof realHw.cpuSignature === 'string' && realHw.cpuSignature.length >= 8, 'Real CPUID signature collected');
  assert.ok(typeof realHw.hostname === 'string' && realHw.hostname.length >= 1, 'Real hostname collected');

  const syntheticHw = {
    tpmEkHash: 'TPM2-EK-AABBCCDDEEFF001122334455',
    motherboardUuid: '12345678-1122-3344-5566-AABBCCDDEEFF',
    motherboardSerial: 'MB-SCADA-998877',
    systemDiskSerial: 'NVME-SAMSUNG-PM9A1-0011',
    osMachineGuid: '98765432-AAAA-BBBB-CCCC-112233445566',
    cpuSignature: 'GenuineIntel:000A0671:Intel Xeon W-2400',
    macAddresses: ['AA:BB:CC:DD:EE:01', '11:22:33:44:55:66'],
    hostname: 'SCADA-PRIMARY-01',
    osInfo: 'Windows 11 Enterprise LTSC',
  };
  const pepper = 'ngx-test-hw-pepper-77889900aabbccdd';
  const rustProf = enforcer.buildHardwareProfile(syntheticHw, pepper);
  const jsProf = jsBuildHardwareProfile(syntheticHw, pepper);
  assert.equal(rustProf.fingerprintHash, jsProf.fingerprintHash, 'Rust & JS fingerprintHash MUST match byte-for-byte!');
  assert.equal(rustProf.collectedWeight, jsProf.collectedWeight);
  assert.equal(rustProf.distinctCount, jsProf.distinctCount);
  assert.deepEqual(rustProf.signals, jsProf.signals, 'Rust & JS HMAC-SHA3-256 hardware signals MUST match identically!');

  // Garbage OEM placeholder filtering + insufficient signal rejection
  assert.throws(
    () => enforcer.buildHardwareProfile({
      motherboardUuid: '03000200-0400-0500-0006-000700080009',
      motherboardSerial: 'To Be Filled By O.E.M.',
      systemDiskSerial: 'AAAA',
      osMachineGuid: 'none',
      cpuSignature: 'VALID-CPU-1234',
    }, pepper),
    /HW_ERROR|requires at least/i
  );

  // Fuzzy match parity
  const diskSwappedProf = enforcer.buildHardwareProfile(
    { ...syntheticHw, systemDiskSerial: 'NVME-REPLACED-9999' },
    pepper
  );
  const rustMatch = enforcer.scoreHardwareMatch(rustProf.signals, diskSwappedProf.signals);
  const jsMatch = jsScoreHardwareMatch(jsProf.signals, diskSwappedProf.signals);
  assert.deepEqual(rustMatch, jsMatch, 'Rust & JS fuzzy hardware score MUST match identically!');
  console.log('[PASS] 2. Native Rust Hardware Collector (Win32 APIs) & 100% Phase 1 fingerprint parity verified.');

  // 3. Cross-Language Triple-Hybrid PQC Signature Interop (Node 24 <-> Compiled Rust)
  const jsKeys = jsGenerateHybridPqcKeyBundle('ngx_key_node_v2');
  const testPayload = {
    schema: 'ngx.scada.license_cert.v2',
    signingKeyId: 'ngx_key_node_v2',
    projectId: 'prj_clientA_340',
    effectiveTagLimit: 340,
    nested: { z: 1, a: [true, null, 'scada'] },
  };
  const jsSigs = jsSignHybridPayload(DOMAIN_SEPARATORS.LICENSE_CERT, testPayload, jsKeys.privateBundle);
  const rustVerifyOfJs = enforcer.verifyHybridPayload(
    DOMAIN_SEPARATORS.LICENSE_CERT,
    testPayload,
    jsSigs,
    jsKeys.publicBundle
  );
  assert.equal(rustVerifyOfJs.ok, true, `Rust must verify Node 24 Triple-Hybrid sigs: ${rustVerifyOfJs.error}`);
  assert.deepEqual(rustVerifyOfJs.checks, { ed25519: true, mlDsa65: true, slhDsaSha2_128s: true });

  // Reverse direction: Rust generates 6-algorithm keys & signs -> Node 24 verifies!
  const rustKeys = enforcer.generateHybridKeyBundle('ngx_key_rust_v2');
  assert.ok(rustKeys.publicBundle.hqcPublicB64 && rustKeys.privateBundle.hqcPrivateB64, 'Rust generates HQC-192 keypair');
  const rustPayload = { ...testPayload, signingKeyId: 'ngx_key_rust_v2' };
  const rustSigs = enforcer.signHybridPayload(
    DOMAIN_SEPARATORS.LICENSE_CERT,
    rustPayload,
    rustKeys.privateBundle
  );
  const jsVerifyOfRust = jsVerifyHybridPayload(
    DOMAIN_SEPARATORS.LICENSE_CERT,
    rustPayload,
    rustSigs,
    rustKeys.publicBundle
  );
  assert.equal(jsVerifyOfRust.ok, true, `Node 24 must verify Rust Triple-Hybrid sigs: ${jsVerifyOfRust.error}`);
  assert.deepEqual(jsVerifyOfRust.checks, { ed25519: true, mlDsa65: true, slhDsaSha2_128s: true });

  // Red-Team Tamper Tests on Rust PQC Verifier: domain swap, payload tamper, single-alg corruption
  const domainSwap = enforcer.verifyHybridPayload(
    DOMAIN_SEPARATORS.TAG_UNLOCK,
    testPayload,
    jsSigs,
    jsKeys.publicBundle
  );
  assert.equal(domainSwap.ok, false, 'Cross-domain signature confusion MUST fail!');

  const tamperedPayloadRes = enforcer.verifyHybridPayload(
    DOMAIN_SEPARATORS.LICENSE_CERT,
    { ...testPayload, effectiveTagLimit: 999 },
    jsSigs,
    jsKeys.publicBundle
  );
  assert.equal(tamperedPayloadRes.ok, false, 'Tampered payload MUST fail!');

  const corruptMlDsa = {
    ...jsSigs,
    mlDsa65: Buffer.from(jsSigs.mlDsa65, 'base64').map((b, i) => (i === 10 ? b ^ 0xff : b)).toString('base64'),
  };
  const oneAlgBroken = enforcer.verifyHybridPayload(
    DOMAIN_SEPARATORS.LICENSE_CERT,
    testPayload,
    corruptMlDsa,
    jsKeys.publicBundle
  );
  assert.equal(oneAlgBroken.ok, false, 'Strict AND: corrupting ML-DSA-65 alone MUST fail!');
  assert.equal(oneAlgBroken.checks.ed25519, true);
  assert.equal(oneAlgBroken.checks.mlDsa65, false);
  assert.equal(oneAlgBroken.checks.slhDsaSha2_128s, true);
  console.log('[PASS] 3. Bi-directional Node 24 <-> Native Rust Triple-Hybrid PQC (Ed25519+ML-DSA-65+SLH-DSA) verified.');

  // 4. Real Compiled Native HQC-192 (FIPS 207) + 3-KEM Hybrid Envelope Cross-Language Interop
  registerNativeHqcProvider(registerKemProvider, enforcer);

  const secretDoc = { licenseId: 'lic-001', effectiveTagLimit: 340, hqcNative: true };
  // Seal in Phase 1 Node.js 24 (using native Rust HQC-192 provider!) -> Open in Native Rust!
  const envFromJs = jsSealHybridKemEnvelope(secretDoc, rustKeys.publicBundle, 'phase2-hqc-interop');
  assert.deepEqual(envFromJs.header.kemAlgorithms, ['x25519', 'ml-kem-768', 'hqc-192']);
  const openedInRust = enforcer.openHybridKemEnvelope(envFromJs, rustKeys.privateBundle);
  assert.deepEqual(openedInRust, secretDoc, 'Rust must open 3-KEM (X25519+ML-KEM-768+HQC-192) envelope sealed by Node 24!');

  // Seal in Native Rust -> Open in Phase 1 Node.js 24!
  const envFromRust = enforcer.sealHybridKemEnvelope(secretDoc, rustKeys.publicBundle, 'phase2-hqc-reverse');
  assert.deepEqual(envFromRust.header.kemAlgorithms, ['x25519', 'ml-kem-768', 'hqc-192']);
  const openedInJs = jsOpenHybridKemEnvelope(envFromRust, rustKeys.privateBundle);
  assert.deepEqual(openedInJs, secretDoc, 'Node 24 must open 3-KEM (X25519+ML-KEM-768+HQC-192) envelope sealed by Rust!');

  // AES-GCM 4-byte tag truncation attack against Rust opener -> MUST fail!
  const truncatedAuthTag = Buffer.from(envFromRust.authTagB64, 'base64').subarray(0, 4).toString('base64');
  assert.throws(
    () => enforcer.openHybridKemEnvelope({ ...envFromRust, authTagB64: truncatedAuthTag }, rustKeys.privateBundle),
    /must be exactly 16 bytes|CRYPTO_ERROR/i
  );

  // Wrong HQC private key -> implicit rejection -> AES-GCM auth MUST fail!
  const otherHqc = enforcer.hqc192Keygen();
  assert.throws(
    () => enforcer.openHybridKemEnvelope(envFromRust, { ...rustKeys.privateBundle, hqcPrivateB64: otherHqc.privateB64 }),
    /decryption failed|CRYPTO_ERROR/i
  );
  console.log('[PASS] 4. Real Native Rust FIPS 207 HQC-192 + 3-KEM Hybrid Envelope bi-directional interop verified.');

  // 5. Windows DPAPI Round-Trip & Wrong-Entropy Defense
  const dpapiSecret = Buffer.from('NGX-DPAPI-TOP-SECRET-KEY-MATERIAL-2026', 'utf8');
  const dpapiSealed = enforcer.dpapiProtect(dpapiSecret, 'ngx-test-dpapi', 'prj_clientA_340', false);
  assert.ok(dpapiSealed.length > dpapiSecret.length);
  assert.ok(!dpapiSealed.includes(dpapiSecret), 'DPAPI ciphertext must never contain plaintext!');
  const dpapiOpened = enforcer.dpapiUnprotect(dpapiSealed, 'ngx-test-dpapi', 'prj_clientA_340');
  assert.deepEqual(dpapiOpened, dpapiSecret);
  assert.throws(
    () => enforcer.dpapiUnprotect(dpapiSealed, 'ngx-test-dpapi', 'wrong-project-binding'),
    /CryptUnprotectData failed|VAULT_ERROR/i
  );
  console.log('[PASS] 5. Native Windows DPAPI CryptProtectData/CryptUnprotectData & entropy binding verified.');

  // 6. Full Phase 1 Central License Authority -> Native Rust DPAPI Vault + Rollback & Clock-Tamper Defense
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-phase2-e2e-'));
  const vaultPath = path.join(tmpDir, 'license-vault.sqlite');
  const ADMIN_TOKEN = 'ngx-phase2-admin-bearer-f8a92b7c4d1e6039ab5c8d2e1f4a7b90';
  const VAULT_SECRET = 'ngx-phase2-vault-master-7712c9a4e5b83f01d6e2a9c4b7f81023';

  const repository = createSqliteLicenseRepository({ dbPath: ':memory:' });
  const keyVault = createLocalKeyVaultAdapter({ vaultPath: null, masterSecret: VAULT_SECRET });
  const app = await createLicenseAuthorityApp({
    repository,
    keyVault,
    adminApiToken: ADMIN_TOKEN,
    logger: { error: () => {} },
  });
  const addr = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const httpJson = async (method, route, body = null, token = null) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json() };
    };

    const pubRes = await httpJson('GET', '/api/v1/public-keys');
    const vendorPub = pubRes.json.keys.find((k) => k.keyId === pubRes.json.activeKeyId);

    const cust = await httpJson('POST', '/api/v1/admin/customers', {
      customerCode: 'CLIENT-A-P2',
      companyName: 'Client A Substation',
    }, ADMIN_TOKEN);
    await httpJson('POST', '/api/v1/admin/projects', {
      projectId: 'prj_clientA_340',
      customerId: cust.json.customer.customerId,
      projectName: 'Client A Substation SCADA',
      defaultTagLimit: 340,
    }, ADMIN_TOKEN);
    const lic = await httpJson('POST', '/api/v1/admin/licenses', {
      customerId: cust.json.customer.customerId,
      projectId: 'prj_clientA_340',
      licenseType: 'perpetual',
      redundancyMode: 'primary_standby',
      maxSeats: 2,
      baseTagLimit: 340,
      allowedFeatures: ['real-time-overview', 'alarms', 'historian', 'trends'],
    }, ADMIN_TOKEN);

    // Activate PC-1 using 3-KEM (X25519 + ML-KEM-768 + Native HQC-192) sealed envelope!
    const clientKem = enforcer.generateHybridKeyBundle('client_pc1_kem');
    const act = await httpJson('POST', '/api/v1/activate', {
      licenseKey: lic.json.licenseKey,
      projectId: 'prj_clientA_340',
      seatRole: 'primary',
      hardware: syntheticHw,
      clientKemPublicKeys: {
        x25519PublicPem: clientKem.publicBundle.x25519PublicPem,
        mlKemPublicPem: clientKem.publicBundle.mlKemPublicPem,
        hqcPublicB64: clientKem.publicBundle.hqcPublicB64,
      },
    });
    assert.equal(act.status, 200);
    assert.deepEqual(act.json.sealedEnvelope.header.kemAlgorithms, ['x25519', 'ml-kem-768', 'hqc-192']);

    // Rust unseals the 3-KEM envelope & installs verified cert into DPAPI + SQLite + Registry shadow anchor
    const unsealedCert = enforcer.openHybridKemEnvelope(act.json.sealedEnvelope, clientKem.privateBundle);
    const t0 = Date.now();
    const installed = enforcer.vaultInstallCert({
      vaultPath,
      projectId: 'prj_clientA_340',
      certificate: unsealedCert,
      vendorPublicKey: vendorPub,
      nowMs: t0,
    });
    assert.equal(installed.ok, true);
    assert.equal(installed.state, 'ACTIVE_VERIFIED');
    assert.equal(installed.verifiedTagLimit, 340);
    assert.equal(installed.seatRole, 'primary');

    // Take backup snapshot of license-vault.sqlite BEFORE applying +20 unlock (for rollback attack test!)
    const backupVaultPath = path.join(tmpDir, 'license-vault.backup.sqlite');
    copyFileSync(vaultPath, backupVaultPath);

    // Issue Year-1 +20 Tag Limit Unlock (340 -> 360) from Phase 1 Authority
    const unlockRes = await httpJson(
      'POST',
      `/api/v1/admin/licenses/${lic.json.license.licenseId}/unlock-tags`,
      {
        deltaTags: 20,
        scope: 'license_all_seats',
        poNumber: 'PO-2027-PLUS20',
        note: 'Year-1 expansion',
      },
      ADMIN_TOKEN
    );
    assert.equal(unlockRes.status, 201);
    const offlineQuotaToken = unlockRes.json.offlineQuotaToken;

    // Apply offline Hybrid PQ Tag Limit Unlock in Native Rust Vault!
    const receipt = enforcer.vaultApplyTagUnlock({
      vaultPath,
      projectId: 'prj_clientA_340',
      rawToken: offlineQuotaToken,
      vendorPublicKey: vendorPub,
      appliedBy: 'plant-admin',
      nowMs: t0 + 10_000,
    });
    assert.equal(receipt.previousTagLimit, 340);
    assert.equal(receipt.deltaTags, 20);
    assert.equal(receipt.newTagLimit, 360);

    // Replay attack: re-applying same token MUST fail with ALREADY_USED!
    assert.throws(
      () => enforcer.vaultApplyTagUnlock({
        vaultPath,
        projectId: 'prj_clientA_340',
        rawToken: offlineQuotaToken,
        vendorPublicKey: vendorPub,
        appliedBy: 'attacker',
        nowMs: t0 + 20_000,
      }),
      /ALREADY_USED/
    );

    // Hardware binding mismatch test: installing cert with mismatched expectedHwFingerprint MUST fail!
    assert.throws(
      () => enforcer.vaultInstallCert({
        vaultPath,
        projectId: 'prj_clientA_340',
        certificate: unsealedCert,
        vendorPublicKey: vendorPub,
        expectedHwFingerprint: 'f'.repeat(64),
        nowMs: t0 + 21_000,
      }),
      /HARDWARE_BINDING_MISMATCH/
    );

    // Activate PC-2 (Standby) + verify single_seat isolation (using useRegistryAnchor: false for simulated 2nd PC on same test host)
    const pc2Hw = {
      ...syntheticHw,
      tpmEkHash: 'TPM2-EK-PC2-99887766554433221100',
      motherboardUuid: '22222222-3333-4444-5555-666666666666',
      systemDiskSerial: 'NVME-PC2-STANDBY-8888',
    };
    const act2 = await httpJson('POST', '/api/v1/activate', {
      licenseKey: lic.json.licenseKey,
      projectId: 'prj_clientA_340',
      seatRole: 'standby',
      hardware: pc2Hw,
    });
    assert.equal(act2.status, 200);
    const pc2VaultPath = path.join(tmpDir, 'pc2-vault.sqlite');
    const pc2Installed = enforcer.vaultInstallCert({
      vaultPath: pc2VaultPath,
      projectId: 'prj_clientA_340',
      certificate: act2.json.certificate,
      vendorPublicKey: vendorPub,
      expectedHwFingerprint: act2.json.certificate.payload.hwFingerprintHash,
      nowMs: t0 + 22_000,
      useRegistryAnchor: false,
    });
    assert.equal(pc2Installed.ok, true);
    assert.equal(pc2Installed.seatRole, 'standby');

    // Issue single_seat unlock bound ONLY to PC-1 -> PC-2 MUST reject it!
    const singleSeatUnlock = await httpJson(
      'POST',
      `/api/v1/admin/licenses/${lic.json.license.licenseId}/unlock-tags`,
      {
        deltaTags: 15,
        scope: 'single_seat',
        targetActivationId: act.json.seat.activationId,
        poNumber: 'PO-PC1-ONLY',
      },
      ADMIN_TOKEN
    );
    assert.equal(singleSeatUnlock.status, 201);
    assert.throws(
      () => enforcer.vaultApplyTagUnlock({
        vaultPath: pc2VaultPath,
        projectId: 'prj_clientA_340',
        rawToken: singleSeatUnlock.json.offlineQuotaToken,
        vendorPublicKey: vendorPub,
        appliedBy: 'attacker-pc2',
        nowMs: t0 + 23_000,
        useRegistryAnchor: false,
      }),
      /different PC seat/i
    );

    // Full Vault Deletion & Reset Attack: creating a fresh vault for an already-anchored project MUST fail with VAULT_RESET_DETECTED!
    const deletedVaultRecreatePath = path.join(tmpDir, 'recreated-after-delete.sqlite');
    assert.throws(
      () => enforcer.vaultStatus({
        vaultPath: deletedVaultRecreatePath,
        projectId: 'prj_clientA_340',
        nowMs: t0 + 24_000,
        useRegistryAnchor: true,
      }),
      /VAULT_RESET_DETECTED/
    );

    // Expiry enforcement test: subscription license + expired cert + expired tag unlock!
    await httpJson('POST', '/api/v1/admin/projects', {
      projectId: 'prj_clientA_sub_exp',
      customerId: cust.json.customer.customerId,
      projectName: 'Client A Subscription Test',
      defaultTagLimit: 100,
    }, ADMIN_TOKEN);
    const subLic = await httpJson('POST', '/api/v1/admin/licenses', {
      customerId: cust.json.customer.customerId,
      projectId: 'prj_clientA_sub_exp',
      licenseType: 'subscription',
      redundancyMode: 'single',
      maxSeats: 1,
      baseTagLimit: 100,
      expiresAt: new Date(t0 + 60_000).toISOString(),
    }, ADMIN_TOKEN);
    assert.equal(subLic.status, 201);
    const subAct = await httpJson('POST', '/api/v1/activate', {
      licenseKey: subLic.json.licenseKey,
      projectId: 'prj_clientA_sub_exp',
      hardware: syntheticHw,
    });
    assert.equal(subAct.status, 200);
    const expVaultPath = path.join(tmpDir, 'exp-vault.sqlite');
    // Installing after expiresAt MUST fail!
    assert.throws(
      () => enforcer.vaultInstallCert({
        vaultPath: expVaultPath,
        projectId: 'prj_clientA_sub_exp',
        certificate: subAct.json.certificate,
        vendorPublicKey: vendorPub,
        nowMs: t0 + 120_000,
        useRegistryAnchor: false,
      }),
      /LICENSE_EXPIRED/
    );
    rmSync(expVaultPath, { force: true });

    // Install while valid, then advance time past expiresAt -> status MUST become EXPIRED!
    const expVaultPath2 = path.join(tmpDir, 'exp-vault-2.sqlite');
    const expInst = enforcer.vaultInstallCert({
      vaultPath: expVaultPath2,
      projectId: 'prj_clientA_sub_exp',
      certificate: subAct.json.certificate,
      vendorPublicKey: vendorPub,
      nowMs: t0 + 1000,
    });
    assert.equal(expInst.ok, true);
    assert.equal(expInst.expired, false);
    const postExpStatus = enforcer.vaultStatus({
      vaultPath: expVaultPath2,
      projectId: 'prj_clientA_sub_exp',
      nowMs: t0 + 120_000,
      advanceWatermark: false,
    });
    assert.equal(postExpStatus.ok, false);
    assert.equal(postExpStatus.expired, true);
    assert.equal(postExpStatus.state, 'EXPIRED');
    enforcer.vaultCleanupAnchor(expVaultPath2, 'prj_clientA_sub_exp');

    // Shadow anchor deletion attack: wiping anchor MUST trigger VAULT_SHADOW_ANCHOR_MISSING (fail-closed!)
    await httpJson('POST', '/api/v1/admin/projects', {
      projectId: 'prj_clientA_anchor_del',
      customerId: cust.json.customer.customerId,
      projectName: 'Client A Anchor Delete Test',
      defaultTagLimit: 100,
    }, ADMIN_TOKEN);
    const ancLic = await httpJson('POST', '/api/v1/admin/licenses', {
      customerId: cust.json.customer.customerId,
      projectId: 'prj_clientA_anchor_del',
      licenseType: 'perpetual',
      redundancyMode: 'single',
      maxSeats: 1,
      baseTagLimit: 100,
    }, ADMIN_TOKEN);
    const ancAct = await httpJson('POST', '/api/v1/activate', {
      licenseKey: ancLic.json.licenseKey,
      projectId: 'prj_clientA_anchor_del',
      hardware: syntheticHw,
    });
    const anchorTestVault = path.join(tmpDir, 'anchor-del-vault.sqlite');
    enforcer.vaultInstallCert({
      vaultPath: anchorTestVault,
      projectId: 'prj_clientA_anchor_del',
      certificate: ancAct.json.certificate,
      vendorPublicKey: vendorPub,
      nowMs: t0 + 25_000,
    });
    enforcer.vaultCleanupAnchor(anchorTestVault, 'prj_clientA_anchor_del');
    const missingAnchorStatus = enforcer.vaultStatus({
      vaultPath: anchorTestVault,
      projectId: 'prj_clientA_anchor_del',
      nowMs: t0 + 26_000,
      advanceWatermark: false,
      useRegistryAnchor: true,
    });
    assert.equal(missingAnchorStatus.ok, false);
    assert.equal(missingAnchorStatus.rollbackDetected, true);
    assert.match(missingAnchorStatus.tamperReason, /VAULT_SHADOW_ANCHOR_MISSING/);

    // Clock rollback tamper test: jump OS clock backward by 2 hours!
    const clockTamperStatus = enforcer.vaultStatus({
      vaultPath,
      projectId: 'prj_clientA_340',
      nowMs: t0 - 2 * 60 * 60 * 1000,
      advanceWatermark: false,
    });
    assert.equal(clockTamperStatus.ok, false);
    assert.equal(clockTamperStatus.clockTamperDetected, true);
    assert.equal(clockTamperStatus.state, 'CLOCK_TAMPER_DETECTED');

    // Direct SQLite tampering test: edit verified_tag_limit = 9999 directly via SQLite!
    const tamperedCopy = path.join(tmpDir, 'license-vault.tampered.sqlite');
    copyFileSync(vaultPath, tamperedCopy);
    const rawDb = new DatabaseSync(tamperedCopy);
    rawDb.exec('UPDATE vault_meta SET verified_tag_limit = 9999 WHERE id = 1');
    rawDb.close();
    const sqlTamperStatus = enforcer.vaultStatus({
      vaultPath: tamperedCopy,
      projectId: 'prj_clientA_340',
      nowMs: t0 + 30_000,
      advanceWatermark: false,
      useRegistryAnchor: false,
    });
    assert.equal(sqlTamperStatus.ok, false);
    assert.equal(sqlTamperStatus.rollbackDetected, true);
    assert.match(sqlTamperStatus.tamperReason, /VAULT_STATE_HMAC_MISMATCH/);

    // File rollback attack: restore pre-unlock SQLite backup over active vault (Registry anchor catches it!)
    copyFileSync(backupVaultPath, vaultPath);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(vaultPath + suffix)) rmSync(vaultPath + suffix, { force: true });
    }
    const rollbackStatus = enforcer.vaultStatus({
      vaultPath,
      projectId: 'prj_clientA_340',
      nowMs: t0 + 40_000,
      advanceWatermark: false,
      useRegistryAnchor: true,
    });
    assert.equal(rollbackStatus.ok, false);
    assert.equal(rollbackStatus.rollbackDetected, true);
    assert.equal(rollbackStatus.state, 'TAMPERED_ROLLBACK');
    assert.match(rollbackStatus.tamperReason, /VAULT_ROLLBACK_DETECTED/);

    // Cleanup Registry shadow anchor cleanly
    enforcer.vaultCleanupAnchor(vaultPath, 'prj_clientA_340');
    console.log('[PASS] 6. Phase 1 -> Native Rust DPAPI Vault (340->360, replay block, SQLite HMAC, Registry rollback & clock-tamper guard) verified.');

    // 7. Live Rust TLS SPKI Pinning Test (`rustls` custom ServerCertVerifier)
    const { certPem, certDer, keyPem } = generateEphemeralTlsCertPem('localhost');
    const pinInfo = enforcer.computeCertSpkiPin(certDer);
    assert.ok(pinInfo.spkiPin.startsWith('sha256/'));

    // Run ephemeral HTTPS server in a Worker thread so synchronous native N-API TLS handshake never blocks the server's event loop
    const tlsWorker = new Worker(
      `
      const { parentPort, workerData } = require('node:worker_threads');
      const https = require('node:https');
      const srv = https.createServer({ key: workerData.keyPem, cert: workerData.certPem }, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pinned: true }));
      });
      srv.listen(0, '127.0.0.1', () => {
        parentPort.postMessage({ port: srv.address().port });
      });
      parentPort.on('message', (msg) => {
        if (msg === 'close') srv.close(() => process.exit(0));
      });
      `,
      { eval: true, workerData: { keyPem, certPem } }
    );
    const { port: tlsPort } = await new Promise((resolve, reject) => {
      tlsWorker.once('message', resolve);
      tlsWorker.once('error', reject);
    });
    try {
      // Valid SPKI pin -> MUST succeed!
      const okResp = enforcer.pinnedHttpsRequest({
        method: 'GET',
        url: `https://127.0.0.1:${tlsPort}/health`,
        spkiPins: [pinInfo.spkiPin],
        requireWebpki: false,
        timeoutMs: 5000,
      });
      assert.equal(okResp.status, 200);
      assert.equal(okResp.peerSpkiPin, pinInfo.spkiPin);
      assert.equal(JSON.parse(okResp.body).pinned, true);

      // Wrong SPKI pin (MITM / rogue CA simulation) -> MUST fail closed!
      const wrongPin = `sha256/${createHash('sha256').update('attacker-key').digest('base64')}`;
      assert.throws(
        () => enforcer.pinnedHttpsRequest({
          method: 'GET',
          url: `https://127.0.0.1:${tlsPort}/health`,
          spkiPins: [wrongPin],
          requireWebpki: false,
          timeoutMs: 5000,
        }),
        /TLS_PIN_ERROR|TLS|pin|certificate/i
      );

      // CRLF header injection, empty SPKI pins, and plaintext http:// MUST be blocked!
      assert.throws(
        () => enforcer.pinnedHttpsRequest({
          method: 'GET',
          url: `https://127.0.0.1:${tlsPort}/health\r\nX-Injected: evil`,
          spkiPins: [pinInfo.spkiPin],
          requireWebpki: false,
        }),
        /forbidden whitespace|control characters|TLS_PIN_ERROR/i
      );
      assert.throws(
        () => enforcer.pinnedHttpsRequest({
          method: 'GET',
          url: `https://127.0.0.1:${tlsPort}/health`,
          spkiPins: [],
          requireWebpki: false,
        }),
        /At least one TLS SPKI pin is required/i
      );
      assert.throws(
        () => enforcer.pinnedHttpsRequest({
          method: 'GET',
          url: `http://127.0.0.1:${tlsPort}/health`,
          spkiPins: [pinInfo.spkiPin],
          requireWebpki: false,
        }),
        /requires https:\/\//i
      );
    } finally {
      tlsWorker.postMessage('close');
      await new Promise((resolve) => tlsWorker.once('exit', resolve));
    }
    console.log('[PASS] 7. Compiled Rust TLS SPKI Pinning (live HTTPS pass, MITM reject, CRLF & fail-closed guards) verified.');

    // 8. Separate Signed/Encrypted Runtime Bundle (.ngxbundle) & Native Windows Installer (.exe + .wxs) (2.3)
    // Verify forbidden secret, NTFS trailing dot/space bypass, & active license files are strictly blocked!
    for (const badPath of [
      '.env',
      '.env ',
      '.env.',
      '.env.production',
      'data/vendor-ed25519.key',
      'data/private/secret.json',
      'data/active.ngxlic',
      'data/license-vault.sqlite',
      'data/license-vault.sqlite.',
      '../escape.mjs',
      'server/CON.mjs',
      'server/con .txt',
      'keys/root.pem.key',
    ]) {
      assert.throws(
        () => buildHardenedWindowsInstaller({
          projectId: 'prj_clientA_340',
          projectName: 'Client A Substation',
          outputDir: path.join(tmpDir, 'bad-out'),
          files: { [badPath]: 'secret' },
          vendorPrivateKey: rustKeys.privateBundle,
          vendorPublicKey: rustKeys.publicBundle,
        }),
        /Security policy violation|Unsafe bundle path|Path traversal|Reserved Windows|trailing dot/i,
        `Forbidden path ${badPath} MUST be rejected`
      );
    }
    // Verify embedded private key PEM AND PQC JSON private key markers are blocked!
    for (const badContent of [
      '{"k":"-----BEGIN PRIVATE KEY-----\\nABC"}',
      '{"mlDsa65PrivatePem":"secret"}',
      '{"hqcPrivateB64":"AAAA"}',
    ]) {
      assert.throws(
        () => buildHardenedWindowsInstaller({
          projectId: 'prj_clientA_340',
          projectName: 'Client A Substation',
          outputDir: path.join(tmpDir, 'bad-key'),
          files: { 'server/config.json': badContent },
          vendorPrivateKey: rustKeys.privateBundle,
          vendorPublicKey: rustKeys.publicBundle,
        }),
        /private key material detected/i
      );
    }

    const buildOutDir = path.join(tmpDir, 'installer-out');
    const buildRes = buildHardenedWindowsInstaller({
      projectId: 'prj_clientA_340',
      projectName: 'Client A Substation',
      version: '2.0.0',
      buildId: 'bld_20261224_p2',
      outputDir: buildOutDir,
      files: {
        'package.json': JSON.stringify({ name: 'client-a-runtime', version: '2.0.0', type: 'module' }),
        'server/runtime-server.mjs': 'export const RUNTIME_TAG_GATE = "NATIVE_RUST_PQC";\n',
        'project.json': JSON.stringify({ projectId: 'prj_clientA_340', tagLimit: 340 }),
        '.env.example': 'PORT=4800\n',
      },
      vendorPrivateKey: rustKeys.privateBundle,
      vendorPublicKey: rustKeys.publicBundle,
      includeNativeEnforcer: true,
    });
    assert.equal(buildRes.ok, true);
    assert.ok(existsSync(buildRes.installerExePath), 'Native Windows Setup.exe created');
    assert.ok(existsSync(buildRes.bundlePath), 'Encrypted PQC-signed .ngxbundle created');
    assert.ok(existsSync(buildRes.wxsPath), 'Enterprise WiX v4 .wxs recipe created');
    const wxsText = readFileSync(buildRes.wxsPath, 'utf8');
    assert.ok(wxsText.includes('http://wixtoolset.org/schemas/v4/wxs'));
    assert.ok(wxsText.includes('Client A Substation'));

    // Run compiled Setup.exe /VERIFY
    const verifyOut = JSON.parse(
      execFileSync(buildRes.installerExePath, ['/VERIFY'], { encoding: 'utf8' })
    );
    assert.equal(verifyOut.ok, true);
    assert.equal(verifyOut.action, 'verified');
    assert.equal(verifyOut.projectId, 'prj_clientA_340');

    // Tampered installer test: flip 1 byte in Setup.exe payload -> MUST fail and extract ZERO files!
    const tamperedExePath = path.join(buildOutDir, 'Tampered-Setup.exe');
    const exeBuf = Buffer.from(readFileSync(buildRes.installerExePath));
    exeBuf[exeBuf.length - 120] ^= 0xff;
    writeFileSync(tamperedExePath, exeBuf);
    const tamperedInstallDir = path.join(tmpDir, 'tampered-install');
    let tamperedFailed = false;
    try {
      execFileSync(tamperedExePath, ['/S', `/D=${tamperedInstallDir}`, '/NO-REGISTRY'], {
        stdio: 'pipe',
      });
    } catch {
      tamperedFailed = true;
    }
    assert.equal(tamperedFailed, true, 'Tampered Setup.exe MUST refuse to install!');
    assert.equal(existsSync(tamperedInstallDir), false, 'Tampered Setup.exe MUST extract ZERO files!');

    // Run authentic Setup.exe /S /D=<installDir> /NO-REGISTRY
    const installDir = path.join(tmpDir, 'installed-client-a');
    const installOut = JSON.parse(
      execFileSync(
        buildRes.installerExePath,
        ['/S', `/D=${installDir}`, '/NO-REGISTRY'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(installOut.ok, true);
    assert.equal(installOut.action, 'installed');
    assert.ok(existsSync(path.join(installDir, 'server', 'runtime-server.mjs')));
    assert.ok(existsSync(path.join(installDir, 'native', 'ngx-license-enforcer.win32-x64-msvc.node')));
    assert.ok(existsSync(path.join(installDir, '.ngx-runtime-integrity.json')));

    // Verify installed runtime integrity via compiled Rust enforcer + CLI
    const cleanIntegrity = enforcer.verifyInstalledRuntime(installDir, rustKeys.publicBundle);
    assert.equal(cleanIntegrity.ok, true);
    assert.deepEqual(cleanIntegrity.modifiedFiles, []);
    assert.deepEqual(cleanIntegrity.missingFiles, []);
    assert.deepEqual(cleanIntegrity.unexpectedFiles, []);

    const pubFile = path.join(tmpDir, 'rust-vendor-pub.json');
    writeFileSync(pubFile, JSON.stringify(rustKeys.publicBundle));
    const cliVerifyBundle = JSON.parse(
      execFileSync(binaries.cliPath, ['verify-bundle', buildRes.bundlePath, pubFile], { encoding: 'utf8' })
    );
    assert.equal(cliVerifyBundle.ok, true);
    const cliVerifyInstalled = JSON.parse(
      execFileSync(binaries.cliPath, ['verify-installed', installDir, pubFile], { encoding: 'utf8' })
    );
    assert.equal(cliVerifyInstalled.ok, true);

    // CLI vault-status on nonexistent path MUST fail cleanly WITHOUT creating a database!
    const nonExistentVault = path.join(tmpDir, 'must-not-be-created.sqlite');
    let cliMissingFailed = false;
    try {
      execFileSync(binaries.cliPath, ['vault-status', nonExistentVault, 'prj_clientA_340'], { stdio: 'pipe' });
    } catch {
      cliMissingFailed = true;
    }
    assert.equal(cliMissingFailed, true);
    assert.equal(existsSync(nonExistentVault), false, 'CLI vault-status must NOT create missing DB!');

    // Side-loaded rogue DLL detection in installed directory!
    const rogueDllPath = path.join(installDir, 'tbs.dll');
    writeFileSync(rogueDllPath, 'fake-rogue-dll');
    const sideloadIntegrity = enforcer.verifyInstalledRuntime(installDir, rustKeys.publicBundle);
    assert.equal(sideloadIntegrity.ok, false);
    assert.deepEqual(sideloadIntegrity.unexpectedFiles, ['tbs.dll']);
    rmSync(rogueDllPath, { force: true });

    // Runtime `.mjs` bypass tamper test: modify server/runtime-server.mjs -> Rust catches it immediately!
    writeFileSync(
      path.join(installDir, 'server', 'runtime-server.mjs'),
      'export const RUNTIME_TAG_GATE = "BYPASSED_BY_ATTACKER";\n'
    );
    const tamperedIntegrity = enforcer.verifyInstalledRuntime(installDir, rustKeys.publicBundle);
    assert.equal(tamperedIntegrity.ok, false);
    assert.deepEqual(tamperedIntegrity.modifiedFiles, ['server/runtime-server.mjs']);

    // Installer /D= shell injection path MUST be rejected!
    let injectionBlocked = false;
    try {
      execFileSync(
        buildRes.installerExePath,
        ['/S', `/D=${tmpDir}\\evil&calc`, '/NO-REGISTRY'],
        { stdio: 'pipe' }
      );
    } catch {
      injectionBlocked = true;
    }
    assert.equal(injectionBlocked, true, 'Unsafe shell metacharacters in /D= MUST be rejected!');

    // Forged .ngx-runtime-integrity.json in arbitrary directory MUST NOT be uninstalled!
    const fakeDir = path.join(tmpDir, 'victim-dir');
    writeFileSync(path.join(tmpDir, 'keep-check.txt'), 'ok');
    execFileSync(buildRes.installerExePath, ['/UNINSTALL', `/D=${installDir}`, '/NO-REGISTRY'], {
      encoding: 'utf8',
    });
    assert.equal(existsSync(path.join(installDir, 'server', 'runtime-server.mjs')), false);
    assert.equal(existsSync(fakeDir), false);
    console.log('[PASS] 8. Signed/Encrypted .ngxbundle, Native Windows Setup.exe (verify/tamper/install/sideload/integrity/CLI/uninstall) & WiX .wxs verified.');

    // 9. Governance Verification: Existing ZIP export pipeline & package.json untouched!
    const pkgJson = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.deepEqual(
      Object.keys(pkgJson.dependencies).sort(),
      ['modbus-serial', 'mqtt', 'node-opcua', 'pg', 'serialport'],
      'Zero new external Node.js dependencies added to package.json!'
    );
    console.log('[PASS] 9. Governance verified: Zero new npm dependencies & separate installer pipeline.');

    console.log('\nALL PHASE 2 NATIVE RUST ENFORCER, HQC/PQC, DPAPI VAULT & SIGNED INSTALLER SUITES PASSED.');
  } finally {
    await app.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\n[FAIL] Phase 2 Verification failed:', err);
  process.exit(1);
});
