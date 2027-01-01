// Verification Suite for IEC 62443-3-3 SC-8 WAN TLS / mTLS Hardening:
//   - Fail-closed startup validation on partial TLS / mTLS-without-CA configs
//     for both createWitnessServer and createHttpPeerTransport (options & env).
//   - Live HTTPS & strict mTLS handshakes using zero-dependency ECDSA P-256 X.509 v3 certificates
//     generated natively via node:crypto (no external openssl binary required).
//   - TLSv1.2+ enforcement, untrusted CA rejection, missing/rogue client cert rejection,
//     HMAC-SHA256 signed /api/witness/vote over HTTPS/mTLS, and createHttpPeerTransport mTLS + SSRF checks.
//   - Standalone witnessServer.mjs CLI env-var wiring (fail-closed partial env & live mTLS boot).
//
// Run via: node tests/verify-redundancy-wan-tls.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

import { createHttpPeerTransport } from '../modules/redundancy/infrastructure/httpPeerTransport.mjs';
import { createWitnessAdapter } from '../modules/redundancy/infrastructure/witnessAdapter.mjs';
import { createWitnessServer } from '../modules/redundancy/transport/witnessServer.mjs';
import {
  CLUSTER_AUTH_HEADERS,
  createReplayGuard,
  isBlockedSsrfHostname,
  signClusterMessage,
} from '../modules/redundancy/domain/security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency ASN.1 DER + X.509 v3 Certificate Generator (ECDSA P-256)
// ---------------------------------------------------------------------------
function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derSeq(items) {
  return derWrap(0x30, items);
}

function derSet(items) {
  return derWrap(0x31, items);
}

function derInteger(bufOrNum) {
  let buf;
  if (typeof bufOrNum === 'number') {
    const hex = bufOrNum.toString(16);
    buf = Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, 'hex');
  } else {
    buf = Buffer.from(bufOrNum);
  }
  while (buf.length > 1 && buf[0] === 0x00 && (buf[1] & 0x80) === 0) {
    buf = buf.subarray(1);
  }
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derWrap(0x02, buf);
}

function derBitString(buf, unusedBits = 0) {
  return derWrap(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));
}

function derOctetString(buf) {
  return derWrap(0x04, buf);
}

function derOid(dotStr) {
  const parts = dotStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let v = parts[i];
    const enc = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      enc.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...enc);
  }
  return derWrap(0x06, Buffer.from(out));
}

function derUtf8String(str) {
  return derWrap(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date) {
  const yy = String(date.getUTCFullYear()).slice(-2);
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derWrap(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derExplicit(tagNum, content) {
  return derWrap(0xa0 | tagNum, content);
}

function derName(cn) {
  return derSeq([derSet([derSeq([derOid('2.5.4.3'), derUtf8String(cn)])])]);
}

function derExtension(oid, valueDer, critical = false) {
  const items = [derOid(oid)];
  if (critical) items.push(derWrap(0x01, Buffer.from([0xff])));
  items.push(derOctetString(valueDer));
  return derSeq(items);
}

function derToPem(label, derBuf) {
  const b64 = derBuf.toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

// OID 1.2.840.10045.4.3.2 = ecdsa-with-SHA256
const ECDSA_SHA256_ALGO = derSeq([derOid('1.2.840.10045.4.3.2')]);

function issueEcCert({
  subjectCn,
  issuerCn,
  subjectPublicKey,
  issuerPrivateKey,
  isCa = false,
  ekuOids = [],
  sanDns = [],
  sanIps = [],
}) {
  const serial = crypto.randomBytes(12);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const notBefore = new Date(Date.now() - 5 * 60 * 1000);
  const notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const spkiDer = subjectPublicKey.export({ type: 'spki', format: 'der' });

  const extensions = [];
  // BasicConstraints (2.5.29.19)
  extensions.push(
    derExtension(
      '2.5.29.19',
      isCa ? derSeq([derWrap(0x01, Buffer.from([0xff]))]) : derSeq([]),
      true
    )
  );
  // KeyUsage (2.5.29.15)
  // CA: keyCertSign (bit 5) | cRLSign (bit 6) => 0x06, unusedBits=1
  // Leaf: digitalSignature (bit 0) => 0x80, unusedBits=7
  extensions.push(
    derExtension(
      '2.5.29.15',
      isCa ? derBitString(Buffer.from([0x06]), 1) : derBitString(Buffer.from([0x80]), 7),
      true
    )
  );

  if (ekuOids.length > 0) {
    // ExtendedKeyUsage (2.5.29.37)
    extensions.push(derExtension('2.5.29.37', derSeq(ekuOids.map((o) => derOid(o))), false));
  }

  if (sanDns.length > 0 || sanIps.length > 0) {
    // SubjectAltName (2.5.29.17): dNSName [2], iPAddress [7]
    const sanItems = [];
    for (const dnsName of sanDns) {
      sanItems.push(derWrap(0x82, Buffer.from(dnsName, 'ascii')));
    }
    for (const ipStr of sanIps) {
      const octets = ipStr.split('.').map(Number);
      sanItems.push(derWrap(0x87, Buffer.from(octets)));
    }
    extensions.push(derExtension('2.5.29.17', derSeq(sanItems), false));
  }

  const tbsCert = derSeq([
    derExplicit(0, derInteger(2)), // X.509 v3
    derInteger(serial),
    ECDSA_SHA256_ALGO,
    derName(issuerCn),
    derSeq([derUtcTime(notBefore), derUtcTime(notAfter)]),
    derName(subjectCn),
    spkiDer,
    derExplicit(3, derSeq(extensions)),
  ]);

  const sig = crypto.sign('sha256', tbsCert, issuerPrivateKey);
  const certDer = derSeq([tbsCert, ECDSA_SHA256_ALGO, derBitString(sig, 0)]);
  return derToPem('CERTIFICATE', certDer);
}

function generateTestPki(label) {
  const caKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serverKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const clientKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

  const caCn = `MERGE SCADA Test CA (${label})`;
  const caCertPem = issueEcCert({
    subjectCn: caCn,
    issuerCn: caCn,
    subjectPublicKey: caKeys.publicKey,
    issuerPrivateKey: caKeys.privateKey,
    isCa: true,
  });

  const serverCertPem = issueEcCert({
    subjectCn: '127.0.0.1',
    issuerCn: caCn,
    subjectPublicKey: serverKeys.publicKey,
    issuerPrivateKey: caKeys.privateKey,
    isCa: false,
    ekuOids: ['1.3.6.1.5.5.7.3.1'], // id-kp-serverAuth
    sanDns: ['localhost'],
    sanIps: ['127.0.0.1'],
  });
  const serverKeyPem = serverKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });

  const clientCertPem = issueEcCert({
    subjectCn: `scada-node-a-${label}`,
    issuerCn: caCn,
    subjectPublicKey: clientKeys.publicKey,
    issuerPrivateKey: caKeys.privateKey,
    isCa: false,
    ekuOids: ['1.3.6.1.5.5.7.3.2'], // id-kp-clientAuth
  });
  const clientKeyPem = clientKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });

  return {
    caCertPem,
    serverCertPem,
    serverKeyPem,
    clientCertPem,
    clientKeyPem,
  };
}

function httpsJsonRequest({ url, method = 'GET', headers = {}, body = null, tlsOptions = {} }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyBuf = body === null || body === undefined
      ? null
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const reqHeaders = {
      Accept: 'application/json',
      ...headers,
    };
    if (bodyBuf) {
      reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    }

    let negotiatedProtocol = null;
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        agent: false,
        ...tlsOptions,
      },
      (res) => {
        negotiatedProtocol = typeof res.socket?.getProtocol === 'function' ? res.socket.getProtocol() : null;
        const chunks = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            protocol: negotiatedProtocol,
            text,
            json,
          });
        });
      }
    );

    req.on('error', reject);
    if (bodyBuf) req.end(bodyBuf);
    else req.end();
  });
}

function buildSignedWitnessHeaders({ secret, nodeId, clusterId, method, reqPath, bodyStr }) {
  const timestampMs = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = signClusterMessage({
    secret,
    nodeId,
    method,
    path: reqPath,
    body: bodyStr,
    timestampMs,
    nonce,
    clusterId,
  });
  return {
    [CLUSTER_AUTH_HEADERS.nodeId]: nodeId,
    [CLUSTER_AUTH_HEADERS.timestamp]: String(timestampMs),
    [CLUSTER_AUTH_HEADERS.nonce]: nonce,
    [CLUSTER_AUTH_HEADERS.signature]: signature,
    [CLUSTER_AUTH_HEADERS.clusterId]: clusterId,
  };
}

function waitForExit(child, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`Process did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    const t0 = Date.now();
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  }

  console.log('\n=== MERGE AI SCADA Redundancy WAN TLS / mTLS Hardening Verification ===\n');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'merge-wan-tls-'));
  const trustedPki = generateTestPki('trusted');
  const roguePki = generateTestPki('rogue');
  const witnessSecret = `wan-tls-witness-secret-${crypto.randomBytes(16).toString('hex')}`;
  const clusterSecret = `wan-tls-cluster-secret-${crypto.randomBytes(16).toString('hex')}`;

  const certFiles = {
    caPath: path.join(tmpDir, 'ca.pem'),
    serverCertPath: path.join(tmpDir, 'server-cert.pem'),
    serverKeyPath: path.join(tmpDir, 'server-key.pem'),
    clientCertPath: path.join(tmpDir, 'client-cert.pem'),
    clientKeyPath: path.join(tmpDir, 'client-key.pem'),
    rogueClientCertPath: path.join(tmpDir, 'rogue-client-cert.pem'),
    rogueClientKeyPath: path.join(tmpDir, 'rogue-client-key.pem'),
  };

  try {
    await Promise.all([
      fs.writeFile(certFiles.caPath, trustedPki.caCertPem, 'utf8'),
      fs.writeFile(certFiles.serverCertPath, trustedPki.serverCertPem, 'utf8'),
      fs.writeFile(certFiles.serverKeyPath, trustedPki.serverKeyPem, 'utf8'),
      fs.writeFile(certFiles.clientCertPath, trustedPki.clientCertPem, 'utf8'),
      fs.writeFile(certFiles.clientKeyPath, trustedPki.clientKeyPem, 'utf8'),
      fs.writeFile(certFiles.rogueClientCertPath, roguePki.clientCertPem, 'utf8'),
      fs.writeFile(certFiles.rogueClientKeyPath, roguePki.clientKeyPem, 'utf8'),
    ]);

    // -----------------------------------------------------------------------
    // 1. Fail-closed TLS config validation on createWitnessServer
    // -----------------------------------------------------------------------
    await test('1. createWitnessServer fails closed on partial TLS and mTLS-without-CA configs', async () => {
      assert.throws(
        () => createWitnessServer({ secret: witnessSecret, tls: { cert: trustedPki.serverCertPem } }),
        /TLS configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessServer({ secret: witnessSecret, tls: { key: trustedPki.serverKeyPem } }),
        /TLS configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessServer({ secret: witnessSecret, tls: { certPath: certFiles.serverCertPath } }),
        /TLS configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessServer({ secret: witnessSecret, tls: { keyPath: certFiles.serverKeyPath } }),
        /TLS configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessServer({ secret: witnessSecret, tls: { caPath: certFiles.caPath } }),
        /TLS configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessServer({
          secret: witnessSecret,
          tls: {
            cert: trustedPki.serverCertPem,
            key: trustedPki.serverKeyPem,
            requireClientCert: true,
          },
        }),
        /mTLS requires caPath\/ca when requireClientCert is enabled/
      );
      assert.throws(
        () => createWitnessServer({
          secret: witnessSecret,
          tls: { requireClientCert: true },
        }),
        /mTLS requires caPath\/ca when requireClientCert is enabled/
      );
      assert.throws(
        () => createWitnessServer({
          secret: witnessSecret,
          tls: {
            certPath: path.join(tmpDir, 'nonexistent-cert.pem'),
            keyPath: certFiles.serverKeyPath,
          },
        }),
        /unable to read cert file/i
      );

      // Omitted tls remains plain HTTP with backwards-compatible metadata
      const plainWitness = createWitnessServer({ secret: witnessSecret, host: '127.0.0.1', port: 0 });
      try {
        const addr = await plainWitness.start();
        assert.equal(addr.protocol, 'http');
        assert.equal(addr.url, `http://${addr.host}:${addr.port}`);
      } finally {
        await plainWitness.stop();
      }
    });

    // -----------------------------------------------------------------------
    // 2. Fail-closed TLS config validation on createHttpPeerTransport
    // -----------------------------------------------------------------------
    await test('2. createHttpPeerTransport fails closed on partial client cert/key configs (options & env)', async () => {
      assert.throws(
        () => createHttpPeerTransport({ tls: { cert: trustedPki.clientCertPem }, env: {} }),
        /TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createHttpPeerTransport({ tls: { key: trustedPki.clientKeyPem }, env: {} }),
        /TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createHttpPeerTransport({ tls: { certPath: certFiles.clientCertPath }, env: {} }),
        /TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createHttpPeerTransport({
          env: { REDUNDANCY_TLS_CERT_PATH: certFiles.clientCertPath },
        }),
        /TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createHttpPeerTransport({
          env: { REDUNDANCY_TLS_KEY_PATH: certFiles.clientKeyPath },
        }),
        /TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createHttpPeerTransport({
          tls: { caPath: path.join(tmpDir, 'missing-ca.pem') },
          env: {},
        }),
        /unable to read ca file/i
      );
    });

    // -----------------------------------------------------------------------
    // 3. Live HTTPS Witness Server: TLSv1.2+, untrusted CA rejection & signed /vote
    // -----------------------------------------------------------------------
    await test('3. Live HTTPS Witness Server enforces TLSv1.2+, rejects untrusted CA, accepts HMAC-signed /vote', async () => {
      const witness = createWitnessServer({
        secret: witnessSecret,
        host: '127.0.0.1',
        port: 0,
        defaultTtlMs: 10000,
        tls: {
          certPath: certFiles.serverCertPath,
          keyPath: certFiles.serverKeyPath,
        },
      });

      try {
        const addr = await witness.start();
        assert.equal(addr.protocol, 'https');
        assert.equal(addr.url, `https://${addr.host}:${addr.port}`);
        assert.equal(witness.protocol, 'https');

        // 3a. Untrusted client (without custom CA) MUST reject our private CA server cert
        await assert.rejects(
          () => httpsJsonRequest({
            url: `${addr.url}/api/witness/health`,
            tlsOptions: { rejectUnauthorized: true },
          }),
          (err) => Boolean(err && /unable to verify|self-signed|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN/i.test(`${err.code} ${err.message}`))
        );

        // 3b. Attempt to negotiate TLSv1.1 MUST fail (minVersion: TLSv1.2 enforced)
        await assert.rejects(
          () => new Promise((resolve, reject) => {
            const sock = tls.connect({
              host: '127.0.0.1',
              port: addr.port,
              ca: trustedPki.caCertPem,
              minVersion: 'TLSv1',
              maxVersion: 'TLSv1.1',
              rejectUnauthorized: true,
            });
            sock.once('secureConnect', () => {
              const proto = sock.getProtocol();
              sock.destroy();
              resolve(proto);
            });
            sock.once('error', (err) => {
              sock.destroy();
              reject(err);
            });
          }),
          /protocol|version|handshake|alert|ECONNRESET|unsupported/i
        );

        // 3c. Trusted HTTPS client verifies TLSv1.2+ and receives valid HMAC-signed /api/witness/vote
        const voteBody = JSON.stringify({
          clusterId: 'wan-tls-cluster',
          nodeId: 'node-a',
          epoch: 1,
          healthScore: 100,
          ttlMs: 10000,
        });
        const signedHeaders = buildSignedWitnessHeaders({
          secret: witnessSecret,
          nodeId: 'node-a',
          clusterId: 'wan-tls-cluster',
          method: 'POST',
          reqPath: '/api/witness/vote',
          bodyStr: voteBody,
        });

        const voteRes = await httpsJsonRequest({
          url: `${addr.url}/api/witness/vote`,
          method: 'POST',
          headers: signedHeaders,
          body: voteBody,
          tlsOptions: {
            ca: trustedPki.caCertPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
          },
        });

        assert.equal(voteRes.status, 200);
        assert.ok(
          voteRes.protocol === 'TLSv1.2' || voteRes.protocol === 'TLSv1.3',
          `Expected TLSv1.2+, got ${voteRes.protocol}`
        );
        assert.equal(voteRes.json?.ok, true);
        assert.equal(voteRes.json?.granted, true);
        assert.equal(voteRes.json?.holderNodeId, 'node-a');
        assert.equal(voteRes.json?.epoch, 1);

        // 3d. Unsigned /api/witness/vote over HTTPS still fails closed with 401
        const unauthRes = await httpsJsonRequest({
          url: `${addr.url}/api/witness/vote`,
          method: 'POST',
          body: voteBody,
          tlsOptions: { ca: trustedPki.caCertPem, rejectUnauthorized: true },
        });
        assert.equal(unauthRes.status, 401);
        assert.equal(unauthRes.json?.ok, false);
      } finally {
        await witness.stop();
      }
    });

    // -----------------------------------------------------------------------
    // 4. Live Strict mTLS Witness Server (requireClientCert: true)
    // -----------------------------------------------------------------------
    await test('4. Live strict mTLS Witness Server rejects missing/rogue client certs and accepts CA-signed mTLS + HMAC', async () => {
      const witness = createWitnessServer({
        secret: witnessSecret,
        host: '127.0.0.1',
        port: 0,
        defaultTtlMs: 10000,
        tls: {
          certPath: certFiles.serverCertPath,
          keyPath: certFiles.serverKeyPath,
          caPath: certFiles.caPath,
          requireClientCert: true,
        },
      });

      try {
        const addr = await witness.start();
        assert.equal(addr.protocol, 'https');

        // 4a. Client without client certificate MUST be rejected at TLS handshake
        await assert.rejects(
          () => httpsJsonRequest({
            url: `${addr.url}/api/witness/health`,
            tlsOptions: {
              ca: trustedPki.caCertPem,
              rejectUnauthorized: true,
            },
          }),
          /certificate|alert|handshake|ECONNRESET|socket hang up/i
        );

        // 4b. Client with rogue CA-signed client certificate MUST be rejected at TLS handshake
        await assert.rejects(
          () => httpsJsonRequest({
            url: `${addr.url}/api/witness/health`,
            tlsOptions: {
              ca: trustedPki.caCertPem,
              cert: roguePki.clientCertPem,
              key: roguePki.clientKeyPem,
              rejectUnauthorized: true,
            },
          }),
          /certificate|alert|handshake|ECONNRESET|socket hang up|unknown ca/i
        );

        // 4c. Client with trusted CA + valid client certificate succeeds & gets HMAC-signed vote
        const voteBody = JSON.stringify({
          clusterId: 'wan-mtls-cluster',
          nodeId: 'node-b',
          epoch: 2,
          healthScore: 95,
          ttlMs: 10000,
        });
        const signedHeaders = buildSignedWitnessHeaders({
          secret: witnessSecret,
          nodeId: 'node-b',
          clusterId: 'wan-mtls-cluster',
          method: 'POST',
          reqPath: '/api/witness/vote',
          bodyStr: voteBody,
        });

        const mtlsVoteRes = await httpsJsonRequest({
          url: `${addr.url}/api/witness/vote`,
          method: 'POST',
          headers: signedHeaders,
          body: voteBody,
          tlsOptions: {
            ca: trustedPki.caCertPem,
            cert: trustedPki.clientCertPem,
            key: trustedPki.clientKeyPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
          },
        });

        assert.equal(mtlsVoteRes.status, 200);
        assert.ok(mtlsVoteRes.protocol === 'TLSv1.2' || mtlsVoteRes.protocol === 'TLSv1.3');
        assert.equal(mtlsVoteRes.json?.ok, true);
        assert.equal(mtlsVoteRes.json?.granted, true);
        assert.equal(mtlsVoteRes.json?.holderNodeId, 'node-b');
      } finally {
        await witness.stop();
      }
    });

    // -----------------------------------------------------------------------
    // 5. Live createHttpPeerTransport over HTTPS + strict mTLS (explicit tls + env fallback)
    // -----------------------------------------------------------------------
    await test('5. createHttpPeerTransport enforces TLS verification, supports custom CA & mTLS (options + env), preserves HMAC & SSRF', async () => {
      const replayGuard = createReplayGuard({ windowMs: 30000 });
      const seenPeerMeta = [];

      const peerServer = https.createServer(
        {
          cert: trustedPki.serverCertPem,
          key: trustedPki.serverKeyPem,
          ca: trustedPki.caCertPem,
          minVersion: 'TLSv1.2',
          requestCert: true,
          rejectUnauthorized: true,
        },
        (req, res) => {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const auth = replayGuard.verify({
              secret: clusterSecret,
              expectedNodeIds: ['node-a'],
              expectedClusterId: 'wan-peer-cluster',
              expectedTargetNodeId: 'node-b',
              method: req.method,
              path: req.url,
              body: rawBody,
              headers: req.headers,
            });
            if (!auth.ok) {
              res.statusCode = 401;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, code: auth.code, error: auth.reason }));
              return;
            }
            const peerCert = req.socket.getPeerCertificate();
            seenPeerMeta.push({
              authorized: req.socket.authorized,
              protocol: req.socket.getProtocol(),
              clientCn: peerCert?.subject?.CN || '',
              nodeId: auth.nodeId,
            });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, serverTimeMs: Date.now(), peerNode: 'node-b' }));
          });
        }
      );

      await new Promise((resolve, reject) => {
        peerServer.once('error', reject);
        peerServer.listen(0, '127.0.0.1', resolve);
      });
      const peerPort = peerServer.address().port;
      const peerBaseUrl = `https://127.0.0.1:${peerPort}`;
      const clusterConfig = {
        clusterId: 'wan-peer-cluster',
        nodes: [
          { id: 'node-a', baseUrl: 'https://127.0.0.1:49999' },
          { id: 'node-b', baseUrl: peerBaseUrl },
        ],
      };

      try {
        // 5a. Transport WITHOUT custom CA rejects private-CA HTTPS peer (rejectUnauthorized: true)
        const untrustedTransport = createHttpPeerTransport({
          config: clusterConfig,
          secret: clusterSecret,
          localNodeId: 'node-a',
          timeoutMs: 2000,
          tls: null,
          env: {},
        });
        const untrustedRes = await untrustedTransport.sendHeartbeat('node-b', { epoch: 1 });
        assert.equal(untrustedRes.ok, false, 'Untrusted private CA must be rejected');

        // 5b. Transport WITH CA only (no client cert) fails against strict mTLS peer server
        const caOnlyTransport = createHttpPeerTransport({
          config: clusterConfig,
          secret: clusterSecret,
          localNodeId: 'node-a',
          timeoutMs: 2000,
          tls: { caPath: certFiles.caPath },
          env: {},
        });
        const caOnlyRes = await caOnlyTransport.sendHeartbeat('node-b', { epoch: 1 });
        assert.equal(caOnlyRes.ok, false, 'mTLS peer must reject client without client cert');

        // 5c. Transport WITH explicit tls { caPath, certPath, keyPath } succeeds over mTLS + HMAC
        const mtlsTransport = createHttpPeerTransport({
          config: clusterConfig,
          secret: clusterSecret,
          localNodeId: 'node-a',
          timeoutMs: 2000,
          tls: {
            caPath: certFiles.caPath,
            certPath: certFiles.clientCertPath,
            keyPath: certFiles.clientKeyPath,
          },
          env: {},
        });
        const mtlsRes = await mtlsTransport.sendHeartbeat('node-b', { epoch: 2 });
        assert.equal(mtlsRes.ok, true, `Expected mTLS heartbeat success, got error=${mtlsRes.error}`);
        assert.equal(mtlsRes.reachable, true);
        assert.equal(mtlsRes.viaPlant, true);
        assert.equal(mtlsRes.response?.peerNode, 'node-b');

        // 5d. Transport configured via env fallback (REDUNDANCY_TLS_CA_PATH / CERT_PATH / KEY_PATH) succeeds
        const envMtlsTransport = createHttpPeerTransport({
          config: clusterConfig,
          secret: clusterSecret,
          localNodeId: 'node-a',
          timeoutMs: 2000,
          env: {
            REDUNDANCY_TLS_CA_PATH: certFiles.caPath,
            REDUNDANCY_TLS_CERT_PATH: certFiles.clientCertPath,
            REDUNDANCY_TLS_KEY_PATH: certFiles.clientKeyPath,
          },
        });
        const envRes = await envMtlsTransport.sendHeartbeat('node-b', { epoch: 3 });
        assert.equal(envRes.ok, true, `Expected env mTLS heartbeat success, got error=${envRes.error}`);

        assert.equal(seenPeerMeta.length, 2);
        for (const rec of seenPeerMeta) {
          assert.equal(rec.authorized, true);
          assert.ok(rec.protocol === 'TLSv1.2' || rec.protocol === 'TLSv1.3');
          assert.equal(rec.clientCn, 'scada-node-a-trusted');
          assert.equal(rec.nodeId, 'node-a');
        }

        // 5e. SSRF allowlist still blocks non-cluster HTTPS URLs
        const ssrfRes = await mtlsTransport.sendHeartbeat(
          { id: 'evil-node', baseUrl: 'https://169.254.169.254' },
          { epoch: 1 }
        );
        assert.equal(ssrfRes.ok, false);
        assert.equal(ssrfRes.code, 'SSRF_BLOCKED');

        // 5f. Plain HTTP peer still works identically when tls is omitted
        const plainPeer = http.createServer((req, res) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, serverTimeMs: Date.now() }));
        });
        await new Promise((resolve, reject) => {
          plainPeer.once('error', reject);
          plainPeer.listen(0, '127.0.0.1', resolve);
        });
        try {
          const plainPort = plainPeer.address().port;
          const plainTransport = createHttpPeerTransport({
            config: {
              clusterId: 'plain-cluster',
              nodes: [
                { id: 'node-a', baseUrl: 'http://127.0.0.1:49998' },
                { id: 'node-b', baseUrl: `http://127.0.0.1:${plainPort}` },
              ],
            },
            secret: clusterSecret,
            localNodeId: 'node-a',
            env: {},
          });
          const plainRes = await plainTransport.sendHeartbeat('node-b', { epoch: 1 });
          assert.equal(plainRes.ok, true);
        } finally {
          await new Promise((r) => plainPeer.close(r));
        }
      } finally {
        peerServer.closeAllConnections?.();
        await new Promise((r) => peerServer.close(r));
      }
    });

    // -----------------------------------------------------------------------
    // 6. Witness Server CLI Env Wiring (Fail-Closed + Live mTLS Boot)
    // -----------------------------------------------------------------------
    await test('6. witnessServer.mjs CLI fails closed on partial TLS env and boots live mTLS via env vars', async () => {
      const witnessScript = path.join(PROJECT_ROOT, 'modules', 'redundancy', 'transport', 'witnessServer.mjs');

      // 6a. Partial TLS env (cert path without key path) MUST exit non-zero
      const badProc = spawn(process.execPath, [witnessScript], {
        cwd: tmpDir,
        env: {
          ...process.env,
          WITNESS_HOST: '127.0.0.1',
          REDUNDANCY_WITNESS_PORT: '0',
          REDUNDANCY_WITNESS_SECRET: witnessSecret,
          REDUNDANCY_WITNESS_TLS_CERT_PATH: certFiles.serverCertPath,
          REDUNDANCY_WITNESS_TLS_KEY_PATH: '',
          REDUNDANCY_WITNESS_TLS_CA_PATH: '',
          REDUNDANCY_WITNESS_TLS_REQUIRE_CLIENT_CERT: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let badStderr = '';
      badProc.stderr.on('data', (d) => { badStderr += d.toString(); });
      const badExit = await waitForExit(badProc, 5000);
      assert.notEqual(badExit.code, 0, 'Partial TLS env MUST cause non-zero fail-closed exit');
      assert.match(badStderr, /TLS configuration incomplete/i);

      // 6b. Full mTLS env boots live HTTPS mTLS server and serves /api/witness/health
      const goodProc = spawn(process.execPath, [witnessScript], {
        cwd: tmpDir,
        env: {
          ...process.env,
          WITNESS_HOST: '127.0.0.1',
          REDUNDANCY_WITNESS_PORT: '0',
          REDUNDANCY_WITNESS_SECRET: witnessSecret,
          WITNESS_STARTUP_GRACE_MS: '0',
          REDUNDANCY_WITNESS_TLS_CERT_PATH: certFiles.serverCertPath,
          REDUNDANCY_WITNESS_TLS_KEY_PATH: certFiles.serverKeyPath,
          REDUNDANCY_WITNESS_TLS_CA_PATH: certFiles.caPath,
          REDUNDANCY_WITNESS_TLS_REQUIRE_CLIENT_CERT: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      try {
        const listeningUrl = await new Promise((resolve, reject) => {
          let stdout = '';
          let stderr = '';
          const timer = setTimeout(() => {
            reject(new Error(`Witness CLI timed out (stdout=${stdout}, stderr=${stderr})`));
          }, 8000);
          timer.unref?.();
          goodProc.stdout.on('data', (d) => {
            stdout += d.toString();
            const m = stdout.match(/listening on (https:\/\/[^\s]+)/i);
            if (m) {
              clearTimeout(timer);
              resolve(m[1]);
            }
          });
          goodProc.stderr.on('data', (d) => { stderr += d.toString(); });
          goodProc.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Witness CLI exited prematurely with code ${code} (stderr=${stderr})`));
          });
        });

        assert.ok(listeningUrl.startsWith('https://127.0.0.1:'));
        const healthRes = await httpsJsonRequest({
          url: `${listeningUrl}/api/witness/health`,
          tlsOptions: {
            ca: trustedPki.caCertPem,
            cert: trustedPki.clientCertPem,
            key: trustedPki.clientKeyPem,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
          },
        });
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.json?.ok, true);
      } finally {
        try { goodProc.kill('SIGKILL'); } catch {}
        await waitForExit(goodProc, 3000).catch(() => {});
      }
    });

    // -----------------------------------------------------------------------
    // 7. CRIT-1 & LOW-2: pg-lease enforces server clock_timestamp() even when explicitNowMs is passed,
    //    and witness errors redact postgres:// credentials and secret values
    // -----------------------------------------------------------------------
    await test('7. witnessAdapter pg-lease enforces useServerClock:true despite explicitNowMs & redacts error secrets', async () => {
      const capturedArgs = [];
      const mockRepo = {
        async acquireOrRenewLease(args) {
          capturedArgs.push(args);
          return { acquired: true, holderNodeId: args.holderNodeId, fencingToken: 7 };
        },
      };
      const pgConfig = {
        clusterId: 'pg-clock-cluster',
        witness: { mode: 'pg-lease', timeoutMs: 1000 },
      };

      // 7a. Default production mode: clusterCoordinator ALWAYS passes nowMs: Date.now(),
      //     yet witnessAdapter MUST pass useServerClock:true and OMIT nowMs so PG clock_timestamp() rules!
      const prodAdapter = createWitnessAdapter({
        config: pgConfig,
        localNodeId: 'node-a',
        pgRedundancyRepo: mockRepo,
        env: {},
      });
      const resProd = await prodAdapter.acquireOrRenewLease({
        clusterId: 'pg-clock-cluster',
        nodeId: 'node-a',
        ttlMs: 8000,
        nowMs: Date.now(),
      });
      assert.equal(resProd.ok, true);
      assert.equal(resProd.granted, true);
      assert.equal(capturedArgs.length, 1);
      assert.equal(capturedArgs[0].useServerClock, true);
      assert.equal('nowMs' in capturedArgs[0], false, 'Production pg-lease must omit caller nowMs');

      // 7b. Explicit useCallerClock:true on call (unit test injection) passes nowMs & useServerClock:false
      const deterministicTs = 1700000123456;
      const resCallClock = await prodAdapter.acquireOrRenewLease({
        clusterId: 'pg-clock-cluster',
        nodeId: 'node-a',
        ttlMs: 8000,
        nowMs: deterministicTs,
        useCallerClock: true,
      });
      assert.equal(resCallClock.ok, true);
      assert.equal(capturedArgs[1].useServerClock, false);
      assert.equal(capturedArgs[1].nowMs, deterministicTs);

      // 7c. Explicit useCallerClock:true on adapter or injected clock double uses caller clock
      const testAdapter = createWitnessAdapter({
        config: pgConfig,
        localNodeId: 'node-a',
        pgRedundancyRepo: mockRepo,
        useCallerClock: true,
        env: {},
      });
      await testAdapter.acquireOrRenewLease({
        clusterId: 'pg-clock-cluster',
        nodeId: 'node-a',
        ttlMs: 8000,
        nowMs: deterministicTs + 500,
      });
      assert.equal(capturedArgs[2].useServerClock, false);
      assert.equal(capturedArgs[2].nowMs, deterministicTs + 500);

      // 7d. LOW-2 error redaction: postgres:// credentials and witnessSecret MUST be redacted
      const leakSecret = 'SuperSecretWitnessKey998877';
      const failingRepo = {
        async acquireOrRenewLease() {
          throw new Error(`connect failed postgresql://scada_admin:TopPgPass123@10.0.0.9:5432/scada secret=${leakSecret}`);
        },
        async releaseLease() {
          throw new Error(`release failed postgres://ops:AnotherPass99@10.0.0.9/scada (${leakSecret})`);
        },
        async getLease() {
          throw new Error(`status failed postgresql://reader:ReadPass88@10.0.0.9/scada`);
        },
      };
      const leakyAdapter = createWitnessAdapter({
        config: pgConfig,
        localNodeId: 'node-a',
        witnessSecret: leakSecret,
        pgRedundancyRepo: failingRepo,
        env: {},
      });
      const errAcquire = await leakyAdapter.acquireOrRenewLease({ clusterId: 'pg-clock-cluster', nodeId: 'node-a' });
      assert.equal(errAcquire.ok, false);
      assert.ok(!errAcquire.error.includes('TopPgPass123'), 'PG password leaked in acquireOrRenewLease');
      assert.ok(!errAcquire.error.includes(leakSecret), 'Witness secret leaked in acquireOrRenewLease');
      assert.ok(errAcquire.error.includes('[REDACTED]'));

      const errRelease = await leakyAdapter.releaseLease({ clusterId: 'pg-clock-cluster', nodeId: 'node-a' });
      assert.equal(errRelease.ok, false);
      assert.ok(!errRelease.error.includes('AnotherPass99'), 'PG password leaked in releaseLease');
      assert.ok(!errRelease.error.includes(leakSecret), 'Witness secret leaked in releaseLease');

      const errStatus = await leakyAdapter.checkStatus({ clusterId: 'pg-clock-cluster' });
      assert.equal(errStatus.ok, false);
      assert.ok(!errStatus.error.includes('ReadPass88'), 'PG password leaked in checkStatus');
    });

    // -----------------------------------------------------------------------
    // 8. HIGH-1: Live witnessAdapter HTTPS/mTLS handshake + fail-closed TLS validation
    // -----------------------------------------------------------------------
    await test('8. createWitnessAdapter enforces fail-closed TLS config & completes live HTTPS/mTLS with createWitnessServer', async () => {
      // 8a. Fail-closed on partial cert/key or unreadable PEM files (options & env)
      assert.throws(
        () => createWitnessAdapter({ tls: { cert: trustedPki.clientCertPem }, env: {} }),
        /Witness TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessAdapter({ tls: { key: trustedPki.clientKeyPem }, env: {} }),
        /Witness TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessAdapter({ env: { REDUNDANCY_WITNESS_TLS_CERT_PATH: certFiles.clientCertPath } }),
        /Witness TLS client configuration incomplete: both cert and key are required/
      );
      assert.throws(
        () => createWitnessAdapter({ tls: { caPath: path.join(tmpDir, 'nonexistent-witness-ca.pem') }, env: {} }),
        /unable to read ca file/i
      );

      // 8b. Live strict mTLS witness server
      const witness = createWitnessServer({
        secret: witnessSecret,
        host: '127.0.0.1',
        port: 0,
        defaultTtlMs: 10000,
        tls: {
          certPath: certFiles.serverCertPath,
          keyPath: certFiles.serverKeyPath,
          caPath: certFiles.caPath,
          requireClientCert: true,
        },
      });

      try {
        const addr = await witness.start();
        const witnessClusterCfg = {
          clusterId: 'adapter-mtls-cluster',
          witness: {
            mode: 'http-witness',
            url: addr.url,
            timeoutMs: 2500,
          },
        };

        // Untrusted adapter (no custom CA / no client cert) MUST fail closed
        const untrustedAdapter = createWitnessAdapter({
          config: witnessClusterCfg,
          witnessSecret,
          localNodeId: 'node-a',
          env: {},
        });
        const untrustedVote = await untrustedAdapter.acquireOrRenewLease({
          clusterId: 'adapter-mtls-cluster',
          nodeId: 'node-a',
          epoch: 1,
          ttlMs: 10000,
        });
        assert.equal(untrustedVote.ok, false, 'Untrusted witnessAdapter must fail against private-CA mTLS server');

        // CA-only adapter (missing client cert) MUST fail against requireClientCert:true server
        const caOnlyAdapter = createWitnessAdapter({
          config: witnessClusterCfg,
          witnessSecret,
          localNodeId: 'node-a',
          tls: { caPath: certFiles.caPath },
          env: {},
        });
        const caOnlyVote = await caOnlyAdapter.acquireOrRenewLease({
          clusterId: 'adapter-mtls-cluster',
          nodeId: 'node-a',
          epoch: 1,
          ttlMs: 10000,
        });
        assert.equal(caOnlyVote.ok, false, 'mTLS witness server must reject adapter without client cert');

        // Full mTLS adapter via explicit tls options succeeds for vote, status, and release
        const mtlsAdapter = createWitnessAdapter({
          config: witnessClusterCfg,
          witnessSecret,
          localNodeId: 'node-a',
          tls: {
            caPath: certFiles.caPath,
            certPath: certFiles.clientCertPath,
            keyPath: certFiles.clientKeyPath,
          },
          env: {},
        });
        const voteRes = await mtlsAdapter.acquireOrRenewLease({
          clusterId: 'adapter-mtls-cluster',
          nodeId: 'node-a',
          epoch: 3,
          ttlMs: 10000,
        });
        assert.equal(voteRes.ok, true, `Expected mTLS witness vote success, got error=${voteRes.error}`);
        assert.equal(voteRes.granted, true);
        assert.equal(voteRes.holderNodeId, 'node-a');

        const statusRes = await mtlsAdapter.checkStatus({ clusterId: 'adapter-mtls-cluster' });
        assert.equal(statusRes.ok, true);
        assert.equal(statusRes.reachable, true);
        assert.equal(statusRes.holderNodeId, 'node-a');

        // Full mTLS adapter via REDUNDANCY_WITNESS_TLS_* env vars also succeeds
        const envAdapter = createWitnessAdapter({
          config: witnessClusterCfg,
          witnessSecret,
          localNodeId: 'node-a',
          env: {
            REDUNDANCY_WITNESS_TLS_CA_PATH: certFiles.caPath,
            REDUNDANCY_WITNESS_TLS_CERT_PATH: certFiles.clientCertPath,
            REDUNDANCY_WITNESS_TLS_KEY_PATH: certFiles.clientKeyPath,
          },
        });
        const releaseRes = await envAdapter.releaseLease({
          clusterId: 'adapter-mtls-cluster',
          nodeId: 'node-a',
          epoch: 3,
        });
        assert.equal(releaseRes.ok, true, `Expected env mTLS witness release success, got error=${releaseRes.error}`);
        assert.equal(releaseRes.released, true);
      } finally {
        await witness.stop();
      }
    });

    // -----------------------------------------------------------------------
    // 9. HIGH-2: Canonical IPv6 & Cloud Metadata SSRF Hardening
    // -----------------------------------------------------------------------
    await test('9. isBlockedSsrfHostname blocks canonical IPv6 bypasses & cloud metadata while allowing LAN/loopback', () => {
      const mustBlock = [
        '100.100.100.200',
        '169.254.169.254',
        '0.0.0.0',
        'fd00:ec2::254',
        '[fd00:0ec2:0000:0000:0000:0000:0000:0254]',
        '::169.254.169.254',
        '[::a9fe:a9fe]',
        '0:0:0:0:0:ffff:169.254.169.254',
        '::ffff:169.254.169.254',
        '::ffff:0:169.254.169.254',
        '64:ff9b::169.254.169.254',
        '::ffff:100.100.100.200',
        '64:ff9b::100.100.100.200',
        '::',
        '::0',
        '0:0::0',
        '0000:0000:0000:0000:0000:0000:0000:0000',
        'fe80::1',
        'fe80::1%eth0',
        'metadata',
        'instance-data',
        'metadata.google.internal',
        'sub.metadata.google.internal',
        'metadata.goog',
        'metadata.azure.internal',
      ];
      for (const host of mustBlock) {
        assert.equal(isBlockedSsrfHostname(host), true, `Expected SSRF host "${host}" to be BLOCKED`);
      }

      const mustAllow = [
        '192.168.10.11',
        '10.0.0.5',
        '172.16.0.10',
        '127.0.0.1',
        'localhost',
        '::1',
        '[::1]',
        '0:0:0:0:0:0:0:1',
        '::ffff:127.0.0.1',
        '::ffff:192.168.10.11',
        'scada-node-1.plant.local',
      ];
      for (const host of mustAllow) {
        assert.equal(isBlockedSsrfHostname(host), false, `Expected cluster host "${host}" to be ALLOWED`);
      }
    });

    console.log(`\nALL ${passed} WAN TLS / mTLS VERIFICATION TESTS PASSED!\n`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error('\n[FAIL]', err?.stack || err);
  process.exit(1);
});
