// LAN Sync Module — Local Workstation HTTP & SSE Controller
// Mounted at /api/lan-sync/* on the local server (127.0.0.1 ONLY).
// Enforces loopback-only access, RBAC viewer write block, and clean JSON error handling.

import { sanitizePlainObject } from '../domain/contracts.mjs';
import { canMutateLocalSyncConfig, isLoopbackIp, normalizeRemoteIp } from '../domain/securityPolicy.mjs';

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

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(sanitizePlainObject(JSON.parse(raw)));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createLocalHttpController({ syncEngine }) {
  const MAX_SSE_CLIENTS = 64;
  const sseClients = new Set();

  const onSyncEvent = (evt) => {
    const frame = `event: lan-sync\ndata: ${JSON.stringify(evt)}\n\n`;
    for (const res of sseClients) {
      try {
        if (!res.writableEnded) res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };
  syncEngine.emitter.on('event', onSyncEvent);

  const keepAlive = setInterval(() => {
    for (const res of sseClients) {
      try {
        if (!res.writableEnded) res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25_000);
  if (typeof keepAlive.unref === 'function') keepAlive.unref();

  return {
    async handle(req, res, decodedPath) {
      if (!decodedPath.startsWith('/api/lan-sync')) {
        return false;
      }

      // Local management routes MUST only be called from localhost
      const remoteIp = normalizeRemoteIp(req.socket?.remoteAddress || '127.0.0.1');
      if (remoteIp && !isLoopbackIp(remoteIp)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden: LAN Sync management API is localhost-only.' });
        return true;
      }

      const method = String(req.method || 'GET').toUpperCase();
      const isMutating = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
      const trustedActor = req.builderSession?.authenticated ? req.builderSession.user : null;
      if (isMutating && !canMutateLocalSyncConfig(trustedActor)) {
        sendJson(res, 403, { ok: false, code: 'ADMIN_OR_ENGINEER_REQUIRED', error: 'Forbidden: Administrator or Engineer session required to modify LAN Sync configuration.' });
        return true;
      }

      try {
        if (decodedPath === '/api/lan-sync/health' && method === 'GET') {
          const st = syncEngine.getStatus();
          sendJson(res, 200, {
            ok: true,
            module: 'lan-sync',
            enabled: st.enabled,
            listening: st.listener.listening,
            syncPort: st.syncPort,
            peerCount: st.peers.length,
          });
          return true;
        }

        if (decodedPath === '/api/lan-sync/status' && method === 'GET') {
          sendJson(res, 200, syncEngine.getStatus());
          return true;
        }

        if (decodedPath === '/api/lan-sync/events' && method === 'GET') {
          if (sseClients.size >= MAX_SSE_CLIENTS) {
            sendJson(res, 503, { ok: false, code: 'SSE_LIMIT_REACHED', error: 'Too many active LAN Sync event streams.' });
            return true;
          }
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Content-Type-Options': 'nosniff',
          });
          res.write(`event: lan-sync\ndata: ${JSON.stringify({ type: 'connected', status: syncEngine.getStatus() })}\n\n`);
          sseClients.add(res);
          req.on('close', () => sseClients.delete(res));
          return true;
        }

        if (decodedPath === '/api/lan-sync/config' && (method === 'PUT' || method === 'POST')) {
          const body = await readJsonBody(req);
          const status = await syncEngine.updateConfig(body);
          sendJson(res, 200, status);
          return true;
        }

        if (decodedPath === '/api/lan-sync/peers' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = await syncEngine.addPeer(body);
          sendJson(res, 200, result);
          return true;
        }

        if (decodedPath === '/api/lan-sync/peers' && method === 'DELETE') {
          const body = await readJsonBody(req);
          const result = syncEngine.removePeer(body.peerUrl);
          sendJson(res, 200, result);
          return true;
        }

        if (decodedPath === '/api/lan-sync/sync-now' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = await syncEngine.syncNow({ forceReconcile: Boolean(body?.forceReconcile) });
          sendJson(res, 200, result);
          return true;
        }

        sendJson(res, 404, { ok: false, error: `Unknown LAN Sync route: ${method} ${decodedPath}` });
        return true;
      } catch (err) {
        const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 400;
        sendJson(res, status, { ok: false, error: String(err?.message || err).slice(0, 500) });
        return true;
      }
    },

    close() {
      clearInterval(keepAlive);
      syncEngine.emitter.off('event', onSyncEvent);
      for (const res of sseClients) {
        try { res.end(); } catch {}
      }
      sseClients.clear();
    },
  };
}
