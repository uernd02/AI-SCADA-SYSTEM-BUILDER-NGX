// Standalone HTTP Server entry point for the Component Library module.
// Usage: node modules/component-library/standalone.mjs [--port 4721] [--host 127.0.0.1] [--data-dir <path>]
// Also exports startStandaloneServer() for programmatic & automated test hosting.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sendJson } from '../_core/httpUtils.mjs';
import { createComponentLibraryModule } from './http.mjs';

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1] !== undefined) {
      opts.port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length));
    } else if (arg === '--host' && argv[i + 1] !== undefined) {
      opts.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice('--host='.length);
    } else if (arg === '--data-dir' && argv[i + 1] !== undefined) {
      opts.dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = arg.slice('--data-dir='.length);
    }
  }
  return opts;
}

/**
 * Start a standalone HTTP server hosting the Component Library module.
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   dataDir?: string,
 *   dbPath?: string,
 *   checkComponentUsage?: ((componentId: string, component?: any) => any) | null,
 *   seedStarters?: boolean,
 * }} [options]
 */
export async function startStandaloneServer({
  port = 4721,
  host = '127.0.0.1',
  dataDir,
  dbPath,
  checkComponentUsage = null,
  seedStarters = true,
} = {}) {
  const mod = createComponentLibraryModule({
    dataDir,
    dbPath,
    checkComponentUsage,
    seedStarters,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const handled = await mod.handleHttp(req, res, url.pathname, url);
      if (!handled && !res.writableEnded) {
        sendJson(res, 404, {
          ok: false,
          error: `Route not found: ${req.method || 'GET'} ${url.pathname}`,
          code: 'NOT_FOUND',
        });
      }
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, err?.status || 500, {
          ok: false,
          error: String(err?.message || err || 'Internal server error.'),
          code: err?.code || 'INTERNAL_ERROR',
        });
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const actualHost = typeof address === 'object' && address && address.address ? address.address : host;
  const baseUrl = `http://${actualHost === '::' ? '127.0.0.1' : actualHost}:${actualPort}`;

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
    mod.close();
  }

  return {
    server,
    port: actualPort,
    host: actualHost,
    url: baseUrl,
    module: mod,
    close,
  };
}

// Direct CLI execution detection
const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  const cli = parseCliArgs(process.argv.slice(2));
  const rawPort = cli.port !== undefined
    ? cli.port
    : (process.env.PORT !== undefined ? Number(process.env.PORT) : 4721);
  const port = Number.isInteger(rawPort) && rawPort >= 0 ? rawPort : 4721;
  const host = cli.host || process.env.HOST || '127.0.0.1';
  const dataDir = cli.dataDir || process.env.DATA_DIR || path.resolve(process.cwd(), 'data');

  startStandaloneServer({ port, host, dataDir })
    .then((instance) => {
      const health = instance.module.service.health();
      console.log(JSON.stringify({
        event: 'component-library.started',
        url: instance.url,
        port: instance.port,
        host: instance.host,
        dataDir: instance.module.dataDir,
        dbPath: instance.module.dbPath,
        componentCount: health.componentCount,
        categoryCount: health.categoryCount,
      }));

      const shutdown = async (signal) => {
        console.log(JSON.stringify({ event: 'component-library.stopping', signal }));
        try {
          await instance.close();
        } finally {
          process.exit(0);
        }
      };

      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((err) => {
      console.error('[component-library] Failed to start standalone server:', err);
      process.exit(1);
    });
}
