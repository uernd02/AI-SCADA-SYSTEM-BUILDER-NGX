// Composition Root for the Standalone SCADA Runtime Runner module.
// Wires application service and HTTP transport adapter while keeping transport layers clean.

import { createStandaloneRunnerService } from './service.mjs';
import { createStandaloneRunnerHttpHandler } from './http.mjs';

/**
 * Create the complete Standalone Runner module (`server.mjs` imports this).
 *
 * @param {Parameters<typeof createStandaloneRunnerService>[0] & {
 *   resolveBuilderSession?: ((req: any) => any) | null,
 * }} deps
 */
export function createStandaloneRunnerModule(deps = {}) {
  const { resolveBuilderSession = null, ...serviceDeps } = deps;
  const service = createStandaloneRunnerService(serviceDeps);
  const handleHttp = createStandaloneRunnerHttpHandler({
    service,
    resolveBuilderSession,
  });

  return {
    service,
    handleHttp,
    getStatus: () => service.getStatus(),
    close: () => service.close(),
  };
}
