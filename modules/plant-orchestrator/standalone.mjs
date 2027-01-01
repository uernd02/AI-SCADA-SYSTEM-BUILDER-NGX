// Standalone HTTP Server Entrypoint for AI Plant Auto-Builder (modules/plant-orchestrator).
// Usage: node modules/plant-orchestrator/standalone.mjs [--port 4723] [--host 127.0.0.1]
// Zero external dependencies — Node.js built-ins only.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sendJson } from '../_core/httpUtils.mjs';
import { createPlantOrchestratorModule } from './http.mjs';

export const DEFAULT_PORT = 4723;
export const DEFAULT_HOST = '127.0.0.1';

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {
    port: Number(process.env.PLANT_ORCHESTRATOR_PORT || process.env.PORT || DEFAULT_PORT),
    host: process.env.PLANT_ORCHESTRATOR_HOST || process.env.HOST || DEFAULT_HOST,
    componentLibraryUrl: process.env.COMPONENT_LIBRARY_URL || null,
    designStudioUrl: process.env.DESIGN_STUDIO_URL || null,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--port' && argv[i + 1] !== undefined) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p >= 0 && p <= 65535) args.port = p;
    } else if (token.startsWith('--port=')) {
      const p = Number(token.slice('--port='.length));
      if (Number.isInteger(p) && p >= 0 && p <= 65535) args.port = p;
    } else if (token === '--host' && argv[i + 1]) {
      args.host = String(argv[++i]).trim();
    } else if (token.startsWith('--host=')) {
      args.host = token.slice('--host='.length).trim();
    } else if (token === '--component-library-url' && argv[i + 1]) {
      args.componentLibraryUrl = String(argv[++i]).trim();
    } else if (token === '--design-studio-url' && argv[i + 1]) {
      args.designStudioUrl = String(argv[++i]).trim();
    }
  }

  return args;
}

/**
 * Start the Plant Orchestrator standalone HTTP server.
 * Supports `port: 0` for ephemeral test ports.
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   componentService?: any,
 *   designService?: any,
 *   getProjectComm?: any,
 *   getProjectMeta?: any,
 *   providerManager?: any,
 *   onAudit?: any,
 *   componentLibraryUrl?: string | null,
 *   designStudioUrl?: string | null,
 * }} [options]
 */
export async function startStandaloneServer({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  componentService = null,
  designService = null,
  getProjectComm = null,
  getProjectMeta = null,
  providerManager = null,
  onAudit = null,
  componentLibraryUrl = null,
  designStudioUrl = null,
} = {}) {
  const mod = createPlantOrchestratorModule({
    componentService,
    designService,
    getProjectComm,
    getProjectMeta,
    providerManager,
    onAudit,
    componentLibraryUrl,
    designStudioUrl,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const handled = await mod.handle(req, res, parsedUrl.pathname, parsedUrl, {});
      if (!handled) {
        sendJson(res, 404, {
          ok: false,
          code: 'NOT_FOUND',
          error: `Route ${req.method} ${parsedUrl.pathname} not found.`,
          module: mod.id,
        });
      }
    } catch (err) {
      sendJson(res, err?.status || 500, {
        ok: false,
        code: err?.code || 'INTERNAL_ERROR',
        error: String(err?.message || err || 'Internal server error.'),
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const actualHost = typeof address === 'object' && address && address.address ? address.address : host;
  const displayHost = actualHost === '::' || actualHost === '0.0.0.0' ? '127.0.0.1' : actualHost;
  const url = `http://${displayHost}:${actualPort}`;

  const close = () =>
    new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return {
    server,
    port: actualPort,
    host: displayHost,
    url,
    module: mod,
    service: mod.service,
    handler: mod.handle,
    mcpTools: mod.mcpTools,
    close,
  };
}

// Execute only when invoked directly via `node modules/plant-orchestrator/standalone.mjs`
const currentFile = fileURLToPath(import.meta.url);
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entryFile && path.resolve(currentFile) === entryFile) {
  const cli = parseCliArgs();
  startStandaloneServer(cli)
    .then(({ url, close }) => {
      console.log(`[plant-orchestrator] Standalone server listening on ${url}`);
      console.log(`[plant-orchestrator] Health endpoint: ${url}/health`);

      const shutdown = async () => {
        try {
          await close();
        } finally {
          process.exit(0);
        }
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[plant-orchestrator] Failed to start standalone server:', err);
      process.exit(1);
    });
}
