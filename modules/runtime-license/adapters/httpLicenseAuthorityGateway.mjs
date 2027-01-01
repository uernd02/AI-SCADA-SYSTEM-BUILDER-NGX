// Hardened Zero-Dependency HTTP/HTTPS Client for First-Run Online License Activation (Phase 4.1).
// - Invoked ONLY during explicit First-Run Online Activation (ZERO calls during offline operation!)
// - Enforces post-DNS SSRF IP blocking (blocks cloud IMDS, link-local, 0.0.0.0/8, mapped IPv4)
// - Routes HTTPS requests with `tlsSpkiPins` through compiled native Rust `pinnedHttpsRequest()`
// - Strict timeout, 512KB byte cap, redirects disabled (prevents redirect-based SSRF).

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { DEFAULTS } from '../domain/constants.mjs';
import {
  isBlockedSsrfHost,
  isLoopbackHostname,
  makeDomainError,
  normalizeLicenseAuthorityUrl,
} from '../domain/contracts.mjs';

async function resolveAndVerifyNonSsrfAddress(hostname) {
  const cleanHost = String(hostname || '').trim().replace(/^\[|\]$/g, '');
  const explicitLoopback = isLoopbackHostname(cleanHost);
  if (isBlockedSsrfHost(cleanHost, { allowLoopback: explicitLoopback })) {
    throw makeDomainError(400, 'SSRF_BLOCKED', 'License Server host is blocked by SSRF policy.');
  }
  if (net.isIP(cleanHost)) {
    return { address: cleanHost, family: net.isIP(cleanHost) };
  }
  let records;
  try {
    records = await dns.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw makeDomainError(502, 'AUTHORITY_DNS_FAILED', `Could not resolve License Server host "${cleanHost}".`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw makeDomainError(502, 'AUTHORITY_DNS_FAILED', `No DNS records found for "${cleanHost}".`);
  }
  for (const rec of records) {
    if (isBlockedSsrfHost(rec.address, { allowLoopback: explicitLoopback })) {
      throw makeDomainError(400, 'SSRF_BLOCKED', 'License Server DNS resolved to a blocked address.');
    }
  }
  return records[0];
}

function nodePostJson({ targetUrl, resolvedIp, bodyStr, timeoutMs, maxResponseBytes }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const bodyBuf = Buffer.from(bodyStr, 'utf8');
    const lib = parsed.protocol === 'https:' ? https : http;
    let settled = false;

    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        timeout: timeoutMs,
        lookup: (host, opts, cb) => {
          if (typeof opts === 'function') {
            opts(null, resolvedIp.address, resolvedIp.family);
          } else if (opts && opts.all) {
            cb(null, [{ address: resolvedIp.address, family: resolvedIp.family }]);
          } else {
            cb(null, resolvedIp.address, resolvedIp.family);
          }
        },
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(bodyBuf.length),
          Accept: 'application/json',
          'User-Agent': 'NGX-SCADA-Runtime-Enforcer/4.0',
        },
      },
      (res) => {
        const status = Number(res.statusCode || 0);
        if (status >= 300 && status < 400) {
          req.destroy();
          res.destroy();
          finishErr(makeDomainError(502, 'REDIRECT_BLOCKED', 'License Server redirects are blocked for security.'));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > maxResponseBytes) {
            req.destroy();
            res.destroy();
            finishErr(makeDomainError(502, 'RESPONSE_TOO_LARGE', 'License Server response exceeded maximum size.'));
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (settled) return;
          const text = total > 0 ? Buffer.concat(chunks, total).toString('utf8') : '';
          let json = null;
          try {
            json = text.trim() ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          finishOk({ status, json, text });
        });
        res.on('error', (err) => {
          finishErr(makeDomainError(502, 'AUTHORITY_RESPONSE_ERROR', err?.message || 'Response error from License Server.'));
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy();
      finishErr(makeDomainError(504, 'AUTHORITY_TIMEOUT', `License Server request timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    timer.unref?.();

    req.on('timeout', () => {
      req.destroy();
      finishErr(makeDomainError(504, 'AUTHORITY_TIMEOUT', `License Server connection timed out after ${timeoutMs}ms.`));
    });
    req.on('error', (err) => {
      finishErr(
        makeDomainError(
          502,
          'AUTHORITY_UNREACHABLE',
          `Cannot reach Central License Server: ${err?.code || err?.message || 'network error'}. Use Air-Gapped (.req/.ngxlic) tab if offline.`
        )
      );
    });

    req.end(bodyBuf);
  });
}

export function createHttpLicenseAuthorityGateway({
  enforcer = null,
  timeoutMs = DEFAULTS.AUTHORITY_TIMEOUT_MS,
  maxResponseBytes = DEFAULTS.MAX_BODY_BYTES,
} = {}) {
  async function activateOnline({
    licenseServerUrl,
    payload,
    spkiPins = [],
    allowInsecureHttp = false,
  }) {
    const cleanBase = normalizeLicenseAuthorityUrl(licenseServerUrl, { allowInsecureHttp });
    const targetUrl = `${cleanBase}/api/v1/activate`;
    const parsed = new URL(targetUrl);
    const bodyStr = JSON.stringify(payload);

    // ALWAYS perform post-DNS SSRF verification BEFORE either pinned Rust HTTPS or Node HTTP(S) (C-3 / CA-M4)
    const resolvedIp = await resolveAndVerifyNonSsrfAddress(parsed.hostname);

    // 1. Prefer compiled native Rust pinned HTTPS client when SPKI pins are configured on HTTPS
    if (
      parsed.protocol === 'https:' &&
      Array.isArray(spkiPins) &&
      spkiPins.length > 0 &&
      enforcer &&
      typeof enforcer.pinnedHttpsRequest === 'function'
    ) {
      let nativeRes;
      try {
        nativeRes = enforcer.pinnedHttpsRequest({
          method: 'POST',
          url: targetUrl,
          bodyJson: bodyStr,
          spkiPins,
          requireWebpki: true,
          timeoutMs,
        });
      } catch (err) {
        throw makeDomainError(
          502,
          'PINNED_TLS_FAILED',
          `Pinned TLS request to Central License Server failed: ${String(err?.message || err).slice(0, 300)}`
        );
      }
      const status = Number(nativeRes?.status || 0);
      let json = null;
      try {
        json = nativeRes?.body ? JSON.parse(nativeRes.body) : null;
      } catch {
        json = null;
      }
      if (status < 200 || status >= 300) {
        throw makeDomainError(
          status >= 400 && status <= 599 ? status : 502,
          json?.code || `AUTHORITY_HTTP_${status}`,
          json?.error || `Central License Server rejected activation (HTTP ${status}).`
        );
      }
      if (!json || typeof json !== 'object') {
        throw makeDomainError(502, 'INVALID_AUTHORITY_RESPONSE', 'Central License Server returned non-JSON activation response.');
      }
      return json;
    }

    // 2. Hardened Node HTTP/HTTPS with post-DNS SSRF pin & zero redirect following
    const res = await nodePostJson({
      targetUrl,
      resolvedIp,
      bodyStr,
      timeoutMs,
      maxResponseBytes,
    });

    if (res.status < 200 || res.status >= 300) {
      throw makeDomainError(
        res.status >= 400 && res.status <= 599 ? res.status : 502,
        res.json?.code || `AUTHORITY_HTTP_${res.status}`,
        res.json?.error || `Central License Server rejected activation (HTTP ${res.status}).`
      );
    }

    if (!res.json || typeof res.json !== 'object') {
      throw makeDomainError(502, 'INVALID_AUTHORITY_RESPONSE', 'Central License Server returned non-JSON activation response.');
    }
    return res.json;
  }

  return Object.freeze({ activateOnline });
}
