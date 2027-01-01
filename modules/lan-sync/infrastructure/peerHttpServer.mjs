// LAN Sync Module — Dedicated Hardened Peer-to-Peer LAN HTTP Server (node:http ONLY)
// Binds ONLY to the dedicated LAN Sync port (default 4780) when LAN Sync is enabled.
// Enforces:
//   1. Private LAN / Loopback IPv4/IPv6 check (blocks public internet traffic)
//   2. HMAC-SHA256 mutual signature + ±60s timestamp + nonce replay protection
//   3. Strict request body size cap & JSON sanitization
//   4. Zero exposure of local SCADA control / UI / PLC write routes

import http from 'node:http';
import { LAN_SYNC_PROTOCOL_VERSION, SYNC_LIMITS, sanitizePlainObject } from '../domain/contracts.mjs';
import { isPrivateLanIp, normalizeRemoteIp } from '../domain/securityPolicy.mjs';
import { createReplayVerifier } from './cryptoAuth.mjs';

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readRawBody(req, maxBytes = SYNC_LIMITS.MAX_REQUEST_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`Payload exceeds ${maxBytes} bytes limit.`);
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createPeerHttpServer({ getConfig, handlers, onLog = () => {} }) {
  const verifier = createReplayVerifier();
  let server = null;
  let listeningPort = null;
  let bindError = null;

  async function handleRequest(req, res) {
    try {
      const remoteIp = normalizeRemoteIp(req.socket?.remoteAddress || '');
      if (!isPrivateLanIp(remoteIp)) {
        onLog('WARN', 'PEER_IP_BLOCKED', remoteIp, 'Blocked non-private IP on LAN Sync listener');
        sendJson(res, 403, { ok: false, error: 'Forbidden: LAN Sync accepts private Wi-Fi/LAN peers only.' });
        return;
      }

      const cfg = getConfig();
      if (!cfg.enabled || !cfg.hasSecret) {
        sendJson(res, 503, { ok: false, error: 'LAN Sync is disabled or secret not configured.' });
        return;
      }

      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const fullPath = `${parsedUrl.pathname}${parsedUrl.search}`;

      const bodyBuf = (req.method === 'POST' || req.method === 'PUT')
        ? await readRawBody(req, SYNC_LIMITS.MAX_REQUEST_BYTES)
        : Buffer.alloc(0);

      const auth = verifier.verifyRequest({
        headers: req.headers,
        method: req.method,
        reqPath: fullPath,
        bodyBuf,
        secret: cfg.syncSecret,
      });

      if (!auth.ok) {
        onLog('WARN', 'PEER_AUTH_DENIED', remoteIp, auth.reason);
        sendJson(res, auth.status || 403, { ok: false, error: auth.reason });
        return;
      }

      // Reject self-loop requests
      if (auth.nodeId === cfg.nodeId) {
        sendJson(res, 409, { ok: false, error: 'Self-sync rejected (identical nodeId).' });
        return;
      }

      const peerCtx = {
        remoteIp,
        peerNodeId: auth.nodeId,
        peerName: auth.nodeName,
      };

      if (parsedUrl.pathname === '/api/lan-sync/peer/handshake' && req.method === 'GET') {
        const result = await handlers.onHandshake(peerCtx);
        sendJson(res, 200, { ok: true, version: LAN_SYNC_PROTOCOL_VERSION, ...result });
        return;
      }

      if (parsedUrl.pathname === '/api/lan-sync/peer/ops' && req.method === 'GET') {
        const since = Number(parsedUrl.searchParams.get('since') || 0);
        const limit = Number(parsedUrl.searchParams.get('limit') || SYNC_LIMITS.MAX_BATCH_OPS);
        const rawScopes = parsedUrl.searchParams.get('scopes');
        const scopes = rawScopes ? rawScopes.split(',').map((s) => s.trim()).filter(Boolean) : null;
        const result = await handlers.onPullOps(peerCtx, { sinceSeq: since, limit, scopes });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (parsedUrl.pathname === '/api/lan-sync/peer/push' && req.method === 'POST') {
        const body = bodyBuf.length ? sanitizePlainObject(JSON.parse(bodyBuf.toString('utf8'))) : {};
        const result = await handlers.onPushOps(peerCtx, body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (parsedUrl.pathname === '/api/lan-sync/peer/manifest' && req.method === 'GET') {
        const rawScopes = parsedUrl.searchParams.get('scopes');
        const scopes = rawScopes ? rawScopes.split(',').map((s) => s.trim()).filter(Boolean) : null;
        const result = await handlers.onManifest(peerCtx, { scopes });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (parsedUrl.pathname === '/api/lan-sync/peer/entities' && req.method === 'POST') {
        const body = bodyBuf.length ? sanitizePlainObject(JSON.parse(bodyBuf.toString('utf8'))) : {};
        const result = await handlers.onFetchEntities(peerCtx, body);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Unknown LAN Sync peer endpoint.' });
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || 'Internal LAN Sync error').slice(0, 400) });
    }
  }

  return {
    async start() {
      const cfg = getConfig();
      if (!cfg.enabled || !cfg.hasSecret) {
        await this.stop();
        return { listening: false, port: null, error: null };
      }
      if (server && listeningPort === cfg.syncPort) {
        return { listening: true, port: listeningPort, error: null };
      }
      await this.stop();
      bindError = null;

      return new Promise((resolve) => {
        const srv = http.createServer(handleRequest);
        srv.once('error', (err) => {
          bindError = err?.message || String(err);
          onLog('ERROR', 'PEER_SERVER_BIND_FAIL', null, `Port ${cfg.syncPort}: ${bindError}`);
          try { srv.close(); } catch {}
          server = null;
          listeningPort = null;
          resolve({ listening: false, port: null, error: bindError });
        });
        srv.listen(cfg.syncPort, '0.0.0.0', () => {
          server = srv;
          listeningPort = cfg.syncPort;
          bindError = null;
          onLog('INFO', 'PEER_SERVER_READY', null, `LAN Sync peer listener bound on 0.0.0.0:${cfg.syncPort}`);
          resolve({ listening: true, port: listeningPort, error: null });
        });
      });
    },

    async stop() {
      if (!server) {
        listeningPort = null;
        return;
      }
      const srv = server;
      server = null;
      listeningPort = null;
      await new Promise((resolve) => {
        try {
          srv.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },

    getStatus() {
      return {
        listening: Boolean(server && listeningPort),
        port: listeningPort,
        error: bindError,
      };
    },
  };
}
