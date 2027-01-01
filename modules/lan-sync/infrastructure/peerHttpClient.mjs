// LAN Sync Module — Authenticated LAN Peer HTTP Client (node:http ONLY)

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { SYNC_LIMITS } from '../domain/contracts.mjs';
import { isPrivateLanIp, validatePeerUrl } from '../domain/securityPolicy.mjs';
import { signSyncRequest } from './cryptoAuth.mjs';
import { assertPeerClientPort } from '../ports/peerTransportPort.mjs';

function createLanSyncSsrfLookup() {
  return (hostname, options, cb) => {
    const callback = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'object' && options ? options : {};
    const cleanHost = String(hostname || '').replace(/^\[|\]$/g, '');
    if (net.isIP(cleanHost)) {
      if (!isPrivateLanIp(cleanHost)) {
        return callback(Object.assign(new Error(`LAN Sync SSRF blocked IP "${cleanHost}"`), { code: 'SSRF_BLOCKED' }));
      }
      const fam = net.isIP(cleanHost);
      return opts.all ? callback(null, [{ address: cleanHost, family: fam }]) : callback(null, cleanHost, fam);
    }
    dns.lookup(cleanHost, { all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!Array.isArray(addresses) || addresses.length === 0) {
        return callback(new Error(`Unable to resolve LAN Sync peer host "${cleanHost}"`));
      }
      for (const rec of addresses) {
        if (!isPrivateLanIp(rec.address)) {
          return callback(Object.assign(new Error(`LAN Sync post-DNS SSRF blocked resolved IP "${rec.address}"`), { code: 'SSRF_BLOCKED' }));
        }
      }
      return opts.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

function sendSignedJson({ peerUrl, method, reqPath, bodyObj, secret, nodeId, nodeName, timeoutMs = SYNC_LIMITS.HTTP_TIMEOUT_MS }) {
  const urlCheck = validatePeerUrl(peerUrl);
  if (!urlCheck.ok) {
    return Promise.reject(new Error(urlCheck.reason));
  }

  const parsed = new URL(reqPath, urlCheck.normalizedUrl);
  const fullPath = `${parsed.pathname}${parsed.search}`;
  const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : Buffer.alloc(0);

  const authHeaders = signSyncRequest({
    secret,
    nodeId,
    nodeName,
    method,
    reqPath: fullPath,
    bodyBuf,
  });

  const headers = {
    Accept: 'application/json',
    ...authHeaders,
  };
  if (bodyBuf.length > 0) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['Content-Length'] = String(bodyBuf.length);
  }

  const transport = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
        path: fullPath,
        method,
        headers,
        timeout: timeoutMs,
        lookup: createLanSyncSsrfLookup(),
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > SYNC_LIMITS.MAX_REQUEST_BYTES) {
            req.destroy(new Error('Peer response exceeded maximum allowed payload size.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          const status = res.statusCode || 0;
          if (status >= 200 && status < 300 && json && json.ok !== false) {
            resolve({ status, json });
          } else {
            const msg = json?.error || `Peer HTTP ${status}: ${text.slice(0, 200)}`;
            const err = new Error(msg);
            err.status = status;
            reject(err);
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Peer timeout after ${timeoutMs}ms (${urlCheck.normalizedUrl})`));
    });
    req.on('error', reject);
    if (bodyBuf.length > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

export function createPeerHttpClient({ getConfig }) {
  function requireAuth() {
    const cfg = getConfig();
    if (!cfg.hasSecret) {
      throw new Error('Shared Sync Secret must be configured (min 8 chars) before communicating with peers.');
    }
    return cfg;
  }

  const client = {
    async handshake(peerUrl) {
      const cfg = requireAuth();
      const { json } = await sendSignedJson({
        peerUrl,
        method: 'GET',
        reqPath: '/api/lan-sync/peer/handshake',
        secret: cfg.syncSecret,
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
      });
      return json;
    },

    async pushOps(peerUrl, ops) {
      const cfg = requireAuth();
      const { json } = await sendSignedJson({
        peerUrl,
        method: 'POST',
        reqPath: '/api/lan-sync/peer/push',
        bodyObj: {
          fromNodeId: cfg.nodeId,
          fromNodeName: cfg.nodeName,
          ops,
        },
        secret: cfg.syncSecret,
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
      });
      return json;
    },

    async pullOps(peerUrl, { sinceSeq = 0, limit = SYNC_LIMITS.MAX_BATCH_OPS, scopes = null } = {}) {
      const cfg = requireAuth();
      const qs = new URLSearchParams();
      qs.set('since', String(Math.max(0, Number(sinceSeq) || 0)));
      qs.set('limit', String(limit));
      if (Array.isArray(scopes) && scopes.length) {
        qs.set('scopes', scopes.join(','));
      }
      const { json } = await sendSignedJson({
        peerUrl,
        method: 'GET',
        reqPath: `/api/lan-sync/peer/ops?${qs.toString()}`,
        secret: cfg.syncSecret,
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
      });
      return json;
    },

    async fetchManifest(peerUrl, { scopes = null } = {}) {
      const cfg = requireAuth();
      const qs = new URLSearchParams();
      if (Array.isArray(scopes) && scopes.length) {
        qs.set('scopes', scopes.join(','));
      }
      const { json } = await sendSignedJson({
        peerUrl,
        method: 'GET',
        reqPath: `/api/lan-sync/peer/manifest${qs.toString() ? `?${qs.toString()}` : ''}`,
        secret: cfg.syncSecret,
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
      });
      return json;
    },

    async fetchEntities(peerUrl, items) {
      const cfg = requireAuth();
      const { json } = await sendSignedJson({
        peerUrl,
        method: 'POST',
        reqPath: '/api/lan-sync/peer/entities',
        bodyObj: { items },
        secret: cfg.syncSecret,
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
      });
      return json;
    },
  };

  return assertPeerClientPort(client);
}
