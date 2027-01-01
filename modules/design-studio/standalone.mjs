// Standalone HTTP Server Entrypoint for Build Design (2D/3D Studio).
// Runnable via: node modules/design-studio/standalone.mjs [--port 4722] [--host 127.0.0.1] [--data-dir <path>]
// Zero external dependencies — Node.js built-ins ONLY.

import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sendJson } from '../_core/httpUtils.mjs';
import { DEFAULT_PORT } from './domain/contracts.mjs';
import { createDesignStudioModule } from './http.mjs';

function parseCliArgs(argv) {
  const args = {
    port: DEFAULT_PORT,
    host: '127.0.0.1',
    dataDir: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if ((token === '--port' || token === '-p') && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p >= 0 && p <= 65535) args.port = p;
    } else if (token.startsWith('--port=')) {
      const p = Number(token.slice('--port='.length));
      if (Number.isInteger(p) && p >= 0 && p <= 65535) args.port = p;
    } else if (token === '--host' && argv[i + 1]) {
      args.host = String(argv[++i]).trim() || '127.0.0.1';
    } else if (token.startsWith('--host=')) {
      args.host = token.slice('--host='.length).trim() || '127.0.0.1';
    } else if ((token === '--data-dir' || token === '--dataDir') && argv[i + 1]) {
      args.dataDir = path.resolve(argv[++i]);
    } else if (token.startsWith('--data-dir=')) {
      args.dataDir = path.resolve(token.slice('--data-dir='.length));
    }
  }
  return args;
}

/**
 * Boot the Design Studio standalone HTTP server.
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   dataDir?: string,
 *   dbPath?: string,
 *   tagBus?: any,
 *   getProjectComm?: any,
 *   getProjectMeta?: any,
 *   componentService?: any,
 *   onAudit?: any,
 *   keepaliveMs?: number,
 * }} [options]
 */
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;

function resolveAllowedLocalOrigin(req) {
  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  return LOCAL_ORIGIN_RE.test(origin) ? origin : '';
}

export async function startStandaloneServer({
  port = DEFAULT_PORT,
  host = '127.0.0.1',
  dataDir,
  dbPath,
  tagBus = null,
  getProjectComm = null,
  getProjectMeta = null,
  componentService = null,
  onAudit = null,
  resolveSession = null,
  maxSseConnections = 64,
  keepaliveMs = 15_000,
} = {}) {
  const mod = createDesignStudioModule({
    dataDir,
    dbPath,
    tagBus,
    getProjectComm,
    getProjectMeta,
    componentService,
    onAudit,
    resolveSession,
    maxSseConnections,
    keepaliveMs,
  });

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const allowedOrigin = resolveAllowedLocalOrigin(req);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
    }
    if (method === 'OPTIONS') {
      const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-SCADA-Role, X-User-Role, X-NGX-Role, X-User-Actor, X-NGX-Actor',
      };
      if (allowedOrigin) {
        headers['Access-Control-Allow-Origin'] = allowedOrigin;
        headers.Vary = 'Origin';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${host}`);
    const handled = await mod.handleHttp(req, res, url.pathname, url);
    if (!handled && !res.writableEnded) {
      sendJson(res, 404, {
        ok: false,
        error: `Route not found: ${method} ${url.pathname}`,
        code: 'NOT_FOUND',
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const baseUrl = `http://${host}:${boundPort}`;

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      try {
        server.closeAllConnections?.();
      } catch {
        // Ignore on older runtimes
      }
      server.close(() => resolve());
    });
    mod.close();
  }

  return {
    server,
    port: boundPort,
    host,
    url: baseUrl,
    module: mod,
    service: mod.service,
    close,
  };
}

const isMain = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const instance = await startStandaloneServer(cli);
  console.log(`[design-studio] Standalone server listening on ${instance.url} (db: ${instance.service.db.dbPath})`);

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
