// LAN Sync Module — Composition Root (Server Side)
// Clean Hexagonal Wiring: domain <- application <- infrastructure + transport.
// Zero external dependencies; zero business logic mixed into host server.mjs.

import path from 'node:path';
import { createSyncStateStore } from './infrastructure/syncStateDb.mjs';
import { createPeerHttpClient } from './infrastructure/peerHttpClient.mjs';
import { createPeerHttpServer } from './infrastructure/peerHttpServer.mjs';
import { createUdpDiscovery } from './infrastructure/udpDiscovery.mjs';
import { listLocalLanAddresses } from './infrastructure/networkInfo.mjs';
import { createCatalogAdapter } from './infrastructure/adapters/catalogAdapter.mjs';
import { createProtocolAdapter } from './infrastructure/adapters/protocolAdapter.mjs';
import { createProjectsAdapter } from './infrastructure/adapters/projectsAdapter.mjs';
import { createDesignsAdapter } from './infrastructure/adapters/designsAdapter.mjs';
import { createComponentsAdapter } from './infrastructure/adapters/componentsAdapter.mjs';
import { createFeaturesAdapter } from './infrastructure/adapters/featuresAdapter.mjs';
import { createSyncEngine } from './application/syncEngine.mjs';
import { createLocalHttpController } from './transport/localHttpController.mjs';

function parseEnvOverrides(env = process.env) {
  const hasEnabled = env.LAN_SYNC_ENABLED !== undefined;
  const hasSecret = typeof env.LAN_SYNC_SECRET === 'string' && env.LAN_SYNC_SECRET.trim().length > 0;
  const hasName = typeof env.LAN_SYNC_NAME === 'string' && env.LAN_SYNC_NAME.trim().length > 0;
  const hasPort = env.LAN_SYNC_PORT !== undefined;
  const hasDiscPort = env.LAN_SYNC_DISCOVERY_PORT !== undefined;
  return {
    applyEnvOnBoot: hasEnabled || hasSecret || hasName || hasPort,
    enabled: hasEnabled ? (env.LAN_SYNC_ENABLED === '1' || env.LAN_SYNC_ENABLED === 'true') : undefined,
    syncSecret: hasSecret ? env.LAN_SYNC_SECRET.trim() : undefined,
    nodeName: hasName ? env.LAN_SYNC_NAME.trim() : undefined,
    syncPort: hasPort ? Number(env.LAN_SYNC_PORT) : undefined,
    discoveryPort: hasDiscPort ? Number(env.LAN_SYNC_DISCOVERY_PORT) : undefined,
    initialPeers: typeof env.LAN_SYNC_PEERS === 'string'
      ? env.LAN_SYNC_PEERS.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
  };
}

export async function createLanSyncModule({
  dataDir,
  rootDir,
  packagesDir = null,
  verifyDriverArchive = null,
  onReloadProtocols = null,
  onAudit = null,
  env = process.env,
  enableUdpDiscovery = true,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedPackagesDir = packagesDir ? path.resolve(packagesDir) : path.join(resolvedRoot, 'protocol-packages');
  const envOverrides = parseEnvOverrides(env);

  const stateStore = createSyncStateStore({
    dataDir: resolvedDataDir,
    envOverrides,
  });

  const adapters = [
    createCatalogAdapter({ dataDir: resolvedDataDir }),
    createProtocolAdapter({
      packagesDir: resolvedPackagesDir,
      verifyDriverArchive,
      onReloadProtocols,
    }),
    createProjectsAdapter({ dataDir: resolvedDataDir }),
    createDesignsAdapter({ dataDir: resolvedDataDir }),
    createComponentsAdapter({ dataDir: resolvedDataDir }),
    createFeaturesAdapter({ dataDir: resolvedDataDir }),
  ];

  const peerClient = createPeerHttpClient({
    getConfig: () => stateStore.getConfig(),
  });

  // Late-bound container so peerServer & udpDiscovery delegate cleanly into syncEngine
  let engineRef = null;

  const peerServer = createPeerHttpServer({
    getConfig: () => stateStore.getConfig(),
    handlers: {
      onHandshake: (ctx) => engineRef.peerHandlers.onHandshake(ctx),
      onPullOps: (ctx, opts) => engineRef.peerHandlers.onPullOps(ctx, opts),
      onPushOps: (ctx, body) => engineRef.peerHandlers.onPushOps(ctx, body),
      onManifest: (ctx, opts) => engineRef.peerHandlers.onManifest(ctx, opts),
      onFetchEntities: (ctx, body) => engineRef.peerHandlers.onFetchEntities(ctx, body),
    },
    onLog: (lvl, act, peer, detail) => stateStore.appendAudit(lvl, act, peer, detail),
  });

  const udpDiscovery = enableUdpDiscovery
    ? createUdpDiscovery({
        getConfig: () => stateStore.getConfig(),
        onPeerDiscovered: (info) => engineRef?.handlePeerDiscovered(info),
        onLog: (lvl, act, peer, detail) => stateStore.appendAudit(lvl, act, peer, detail),
      })
    : null;

  const syncEngine = createSyncEngine({
    stateStore,
    adapters,
    peerClient,
    peerServer,
    udpDiscovery,
    getLocalAddresses: listLocalLanAddresses,
    onHostAudit: onAudit,
  });
  engineRef = syncEngine;

  // Register any peers passed via LAN_SYNC_PEERS env var
  for (const rawPeerUrl of envOverrides.initialPeers) {
    try {
      await syncEngine.addPeer({ peerUrl: rawPeerUrl, enabled: true });
    } catch {
      // Ignore invalid env peer entries safely
    }
  }

  await syncEngine.start();

  const localController = createLocalHttpController({ syncEngine });

  return {
    engine: syncEngine,
    getStatus: () => syncEngine.getStatus(),
    handleHttp: (req, res, decodedPath, parsedUrl) => localController.handle(req, res, decodedPath, parsedUrl),
    async close() {
      localController.close();
      await syncEngine.close();
    },
  };
}
