// LAN Sync Module — Application Layer Orchestrator (Use Cases)
// Coordinates local change scanning, HLC conflict resolution, multi-peer push/pull,
// initial manifest reconciliation, transitive mesh propagation, and live SSE UI events.
// Depends ONLY on domain/ and ports/ — ZERO direct SQLite or HTTP implementation imports.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  OP_TYPES,
  SYNC_LIMITS,
  SYNC_SCOPES,
  sanitizePlainObject,
  validateSyncOp,
} from '../domain/contracts.mjs';
import { createHlcGenerator, decideRemoteOp } from '../domain/conflictResolver.mjs';
import {
  validateNodeName,
  validatePeerUrl,
  validatePort,
  validateSyncSecret,
} from '../domain/securityPolicy.mjs';

const BASELINE_HLC = '1970-01-01T00:00:00.000Z#000000#baseline';

function compressPayloadToB64(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), 'utf8');
  return gzipSync(jsonBuf, { level: 6 }).toString('base64');
}

function decompressPayloadFromB64(b64) {
  const gzBuf = Buffer.from(String(b64 || ''), 'base64');
  const rawBuf = gunzipSync(gzBuf);
  if (rawBuf.length > SYNC_LIMITS.MAX_REQUEST_BYTES * 2) {
    throw new Error('Decompressed sync payload exceeded safety ceiling.');
  }
  return sanitizePlainObject(JSON.parse(rawBuf.toString('utf8')));
}

export function createSyncEngine({
  stateStore,
  adapters,
  peerClient,
  peerServer = null,
  udpDiscovery = null,
  getLocalAddresses = () => [],
  onHostAudit = null,
}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(50);

  const adapterMap = new Map();
  for (const ad of adapters) {
    adapterMap.set(ad.getScope(), ad);
  }

  const initCfg = stateStore.getConfig();
  const hlc = createHlcGenerator(initCfg.nodeId);

  let busy = false;
  let scanTimer = null;
  let pullTimer = null;
  let closed = false;
  const discoveredPeers = new Map(); // peerUrl -> { peerUrl, peerNodeId, peerName, remoteIp, syncPort, seenAt }

  function emitUiEvent(type, data) {
    emitter.emit('event', {
      type,
      ts: new Date().toISOString(),
      ...data,
    });
  }

  function logAudit(level, action, peer, detail) {
    stateStore.appendAudit(level, action, peer, detail);
    if (typeof onHostAudit === 'function') {
      try {
        onHostAudit(`LAN_SYNC_${action}`, `${peer ? `[${peer}] ` : ''}${detail}`);
      } catch {}
    }
  }

  function enabledScopesList(cfg = stateStore.getConfig()) {
    return SYNC_SCOPES.filter((s) => cfg.scopes[s] !== false && adapterMap.has(s));
  }

  async function withLock(fn) {
    while (busy) {
      await new Promise((r) => setTimeout(r, 25));
      if (closed) return null;
    }
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }

  // Record existing entities once on fresh node boot without creating noisy ops
  async function ensureBaselineForScope(scope) {
    const adapter = adapterMap.get(scope);
    if (!adapter) return;
    if (stateStore.isScopeBaselineDone(scope)) return;

    const digests = await adapter.listEntityDigests();
    for (const [entityKey, contentHash] of digests.entries()) {
      stateStore.upsertEntityState({
        scope,
        entityKey,
        contentHash,
        lastHlcTs: BASELINE_HLC,
        originNodeId: 'baseline',
        isDeleted: false,
      });
    }
    stateStore.markScopeBaselineDone(scope);
  }

  async function scanLocalChangesLocked({ force = false } = {}) {
    const cfg = stateStore.getConfig();
    const scopes = enabledScopesList(cfg);
    const createdOps = [];

    for (const scope of scopes) {
      const adapter = adapterMap.get(scope);
      if (!adapter) continue;

      try {
        await ensureBaselineForScope(scope);

        if (!force && !(await adapter.hasLocalChangesSinceLastScan())) {
          continue;
        }

        const currentDigests = await adapter.listEntityDigests();
        const prevStates = stateStore.listEntityStatesByScope(scope);
        const prevByKey = new Map(prevStates.map((s) => [s.entityKey, s]));

        // 1. Detect Adds & Edits
        for (const [entityKey, contentHash] of currentDigests.entries()) {
          const prev = prevByKey.get(entityKey);
          if (prev && !prev.isDeleted && prev.contentHash === contentHash) {
            continue;
          }
          let exported = null;
          try {
            exported = await adapter.exportEntity(entityKey);
          } catch (err) {
            logAudit('ERROR', 'LOCAL_EXPORT_ERR', null, `${scope}:${entityKey} -> ${err?.message || err}`);
            continue;
          }
          if (!exported) continue;

          const opId = randomUUID();
          const hlcTs = hlc.now();
          const payloadGzB64 = compressPayloadToB64(exported);

          stateStore.upsertEntityState({
            scope,
            entityKey,
            contentHash,
            lastHlcTs: hlcTs,
            originNodeId: cfg.nodeId,
            isDeleted: false,
          });
          const rec = stateStore.recordOp({
            opId,
            originNodeId: cfg.nodeId,
            scope,
            entityKey,
            opType: OP_TYPES.UPSERT,
            hlcTs,
            contentHash,
            payloadGzB64,
          });
          createdOps.push({
            seq: rec.seq,
            opId,
            originNodeId: cfg.nodeId,
            scope,
            entityKey,
            opType: OP_TYPES.UPSERT,
            hlcTs,
            contentHash,
            payloadGzB64,
          });
        }

        // 2. Detect Deletes (tombstone creation)
        for (const prev of prevStates) {
          if (prev.isDeleted) continue;
          if (currentDigests.has(prev.entityKey)) continue;

          const opId = randomUUID();
          const hlcTs = hlc.now();
          const deleteHash = prev.contentHash;

          stateStore.upsertEntityState({
            scope,
            entityKey: prev.entityKey,
            contentHash: deleteHash,
            lastHlcTs: hlcTs,
            originNodeId: cfg.nodeId,
            isDeleted: true,
          });
          const rec = stateStore.recordOp({
            opId,
            originNodeId: cfg.nodeId,
            scope,
            entityKey: prev.entityKey,
            opType: OP_TYPES.DELETE,
            hlcTs,
            contentHash: deleteHash,
            payloadGzB64: null,
          });
          createdOps.push({
            seq: rec.seq,
            opId,
            originNodeId: cfg.nodeId,
            scope,
            entityKey: prev.entityKey,
            opType: OP_TYPES.DELETE,
            hlcTs,
            contentHash: deleteHash,
            payloadGzB64: null,
          });
        }
      } catch (err) {
        logAudit('ERROR', 'LOCAL_SCAN_ERR', null, `Scope ${scope} scan failed: ${err?.message || err}`);
      }
    }

    if (createdOps.length > 0) {
      logAudit('INFO', 'LOCAL_CHANGES', null, `Detected ${createdOps.length} local change(s): ${createdOps.slice(0, 5).map((o) => `${o.opType}:${o.scope}:${o.entityKey}`).join(', ')}`);
      emitUiEvent('local-changes', {
        count: createdOps.length,
        scopes: [...new Set(createdOps.map((o) => o.scope))],
      });
    }

    return createdOps;
  }

  async function applyIncomingOpsLocked(peerCtx, rawOps = []) {
    const cfg = stateStore.getConfig();
    const allowedScopes = new Set(enabledScopesList(cfg));
    const applied = [];
    const skipped = [];
    const errors = [];
    const touchedScopes = new Set();

    for (const rawOp of rawOps) {
      const check = validateSyncOp(rawOp);
      if (!check.ok) {
        errors.push({ opId: rawOp?.opId || null, error: check.reason });
        continue;
      }
      if (!allowedScopes.has(rawOp.scope)) {
        skipped.push({ opId: rawOp.opId, reason: 'scope_disabled' });
        continue;
      }
      if (rawOp.originNodeId === cfg.nodeId) {
        skipped.push({ opId: rawOp.opId, reason: 'own_origin' });
        continue;
      }

      const adapter = adapterMap.get(rawOp.scope);
      if (!adapter) {
        skipped.push({ opId: rawOp.opId, reason: 'no_adapter' });
        continue;
      }

      await ensureBaselineForScope(rawOp.scope);

      const alreadySeen = stateStore.hasOpId(rawOp.opId);
      const localState = stateStore.getEntityState(rawOp.scope, rawOp.entityKey);
      const decision = decideRemoteOp(localState, rawOp, alreadySeen);

      hlc.observe(rawOp.hlcTs);

      if (!decision.apply) {
        if (decision.reason === 'same_content_advance_clock') {
          stateStore.upsertEntityState({
            scope: rawOp.scope,
            entityKey: rawOp.entityKey,
            contentHash: rawOp.contentHash,
            lastHlcTs: rawOp.hlcTs,
            originNodeId: rawOp.originNodeId,
            isDeleted: false,
          });
          stateStore.recordOp(rawOp);
        }
        skipped.push({ opId: rawOp.opId, reason: decision.reason });
        continue;
      }

      try {
        if (rawOp.opType === OP_TYPES.UPSERT) {
          const payload = decompressPayloadFromB64(rawOp.payloadGzB64);
          await adapter.applyUpsert(rawOp.entityKey, payload);
          touchedScopes.add(rawOp.scope);

          // Re-read the exact local digest after upsert to prevent echo on next local scan
          const postDigests = await adapter.listEntityDigests();
          const finalHash = postDigests.get(rawOp.entityKey) || rawOp.contentHash;

          stateStore.upsertEntityState({
            scope: rawOp.scope,
            entityKey: rawOp.entityKey,
            contentHash: finalHash,
            lastHlcTs: rawOp.hlcTs,
            originNodeId: rawOp.originNodeId,
            isDeleted: false,
          });
        } else {
          await adapter.applyDelete(rawOp.entityKey);
          touchedScopes.add(rawOp.scope);
          await adapter.listEntityDigests();

          stateStore.upsertEntityState({
            scope: rawOp.scope,
            entityKey: rawOp.entityKey,
            contentHash: rawOp.contentHash,
            lastHlcTs: rawOp.hlcTs,
            originNodeId: rawOp.originNodeId,
            isDeleted: true,
          });
        }

        stateStore.recordOp(rawOp);
        applied.push({
          opId: rawOp.opId,
          scope: rawOp.scope,
          entityKey: rawOp.entityKey,
          opType: rawOp.opType,
          originNodeId: rawOp.originNodeId,
        });
      } catch (err) {
        errors.push({
          opId: rawOp.opId,
          scope: rawOp.scope,
          entityKey: rawOp.entityKey,
          error: String(err?.message || err),
        });
        logAudit('ERROR', 'APPLY_OP_FAILED', peerCtx?.peerName || peerCtx?.remoteIp, `${rawOp.scope}:${rawOp.entityKey} -> ${err?.message || err}`);
      }
    }

    if (applied.length > 0) {
      const peerLabel = peerCtx?.peerName || peerCtx?.remoteIp || 'peer';
      logAudit(
        'INFO',
        'REMOTE_APPLIED',
        peerLabel,
        `Applied ${applied.length} remote change(s) from ${peerLabel}: ${applied.slice(0, 5).map((a) => `${a.opType}:${a.scope}:${a.entityKey}`).join(', ')}`,
      );
      emitUiEvent('remote-applied', {
        fromPeer: peerLabel,
        fromNodeId: peerCtx?.peerNodeId || null,
        count: applied.length,
        scopes: [...touchedScopes],
        items: applied.slice(0, 20),
      });
    }

    return { applied, skipped, errors };
  }

  async function pushOpsToPeers(ops, excludeNodeId = null) {
    const cfg = stateStore.getConfig();
    if (!cfg.enabled || !cfg.hasSecret || !ops.length) return [];

    const peers = stateStore.listPeers().filter((p) => p.enabled && (!excludeNodeId || p.peerNodeId !== excludeNodeId));
    const results = [];

    for (const peer of peers) {
      try {
        for (let i = 0; i < ops.length; i += SYNC_LIMITS.MAX_BATCH_OPS) {
          const chunk = ops.slice(i, i + SYNC_LIMITS.MAX_BATCH_OPS);
          const resp = await peerClient.pushOps(peer.peerUrl, chunk);
          stateStore.updatePeerStatus(peer.peerUrl, {
            status: 'connected',
            peerNodeId: resp.nodeId || peer.peerNodeId,
            peerName: resp.nodeName || peer.peerName,
            lastError: null,
            lastSeenAt: new Date().toISOString(),
          });
        }
        results.push({ peerUrl: peer.peerUrl, ok: true, pushed: ops.length });
      } catch (err) {
        const msg = String(err?.message || err);
        stateStore.updatePeerStatus(peer.peerUrl, {
          status: 'error',
          lastError: msg.slice(0, 300),
        });
        results.push({ peerUrl: peer.peerUrl, ok: false, error: msg });
      }
    }

    return results;
  }

  async function reconcilePeerState(peer) {
    const cfg = stateStore.getConfig();
    const scopes = enabledScopesList(cfg);
    const manifestResp = await peerClient.fetchManifest(peer.peerUrl, { scopes });
    const remoteItems = Array.isArray(manifestResp.items) ? manifestResp.items : [];

    // Ensure local baselines exist first
    await withLock(async () => {
      for (const s of scopes) {
        await ensureBaselineForScope(s);
      }
    });

    const missingOrNewer = [];
    const remoteDeletes = [];

    for (const item of remoteItems) {
      if (!item || !scopes.includes(item.scope)) continue;
      const localState = stateStore.getEntityState(item.scope, item.entityKey);

      if (item.isDeleted) {
        // Only apply remote delete if remote explicitly deleted a previously existing item with a real HLC
        if (localState && !localState.isDeleted && item.lastHlcTs !== BASELINE_HLC) {
          const decision = decideRemoteOp(localState, {
            opId: `reconcile-del-${item.scope}-${item.entityKey}`,
            opType: OP_TYPES.DELETE,
            hlcTs: item.lastHlcTs,
            contentHash: item.contentHash,
          }, false);
          if (decision.apply) {
            remoteDeletes.push({
              opId: randomUUID(),
              originNodeId: item.originNodeId && item.originNodeId !== 'baseline' ? item.originNodeId : (manifestResp.nodeId || peer.peerNodeId || 'remote_peer'),
              scope: item.scope,
              entityKey: item.entityKey,
              opType: OP_TYPES.DELETE,
              hlcTs: item.lastHlcTs,
              contentHash: item.contentHash,
              payloadGzB64: null,
            });
          }
        }
        continue;
      }

      if (!localState) {
        missingOrNewer.push({ scope: item.scope, entityKey: item.entityKey });
      } else if (localState.isDeleted) {
        // Only resurrect if remote HLC is strictly newer than our delete tombstone
        if (item.lastHlcTs !== BASELINE_HLC) {
          const decision = decideRemoteOp(localState, {
            opId: `reconcile-up-${item.scope}-${item.entityKey}`,
            opType: OP_TYPES.UPSERT,
            hlcTs: item.lastHlcTs,
            contentHash: item.contentHash,
          }, false);
          if (decision.apply) {
            missingOrNewer.push({ scope: item.scope, entityKey: item.entityKey });
          }
        }
      } else if (localState.contentHash !== item.contentHash) {
        const decision = decideRemoteOp(localState, {
          opId: `reconcile-up-${item.scope}-${item.entityKey}`,
          opType: OP_TYPES.UPSERT,
          hlcTs: item.lastHlcTs,
          contentHash: item.contentHash,
        }, false);
        if (decision.apply) {
          missingOrNewer.push({ scope: item.scope, entityKey: item.entityKey });
        }
      }
    }

    let totalApplied = 0;
    const peerCtx = {
      remoteIp: peer.peerUrl,
      peerNodeId: manifestResp.nodeId || peer.peerNodeId,
      peerName: manifestResp.nodeName || peer.peerName || peer.peerUrl,
    };

    if (remoteDeletes.length > 0) {
      const delRes = await withLock(() => applyIncomingOpsLocked(peerCtx, remoteDeletes));
      totalApplied += delRes?.applied?.length || 0;
    }

    // Fetch missing/newer entities in batches of 25
    for (let i = 0; i < missingOrNewer.length; i += 25) {
      const batch = missingOrNewer.slice(i, i + 25);
      const entResp = await peerClient.fetchEntities(peer.peerUrl, batch);
      const opsToApply = [];
      for (const ent of entResp.entities || []) {
        if (!ent || !ent.payloadGzB64) continue;
        opsToApply.push({
          opId: randomUUID(),
          originNodeId: ent.originNodeId && ent.originNodeId !== 'baseline' ? ent.originNodeId : (manifestResp.nodeId || peer.peerNodeId || 'remote_peer'),
          scope: ent.scope,
          entityKey: ent.entityKey,
          opType: OP_TYPES.UPSERT,
          hlcTs: ent.lastHlcTs === BASELINE_HLC ? hlc.now() : ent.lastHlcTs,
          contentHash: ent.contentHash,
          payloadGzB64: ent.payloadGzB64,
        });
      }
      if (opsToApply.length > 0) {
        const res = await withLock(() => applyIncomingOpsLocked(peerCtx, opsToApply));
        totalApplied += res?.applied?.length || 0;
      }
    }

    // Also push any entities WE have that remote does NOT have (so initial pair is immediately two-way!)
    const remoteKeySet = new Set(remoteItems.map((i) => `${i.scope}::${i.entityKey}`));
    const pushOps = [];
    for (const scope of scopes) {
      const localStates = stateStore.listEntityStatesByScope(scope);
      const adapter = adapterMap.get(scope);
      if (!adapter) continue;
      for (const st of localStates) {
        if (st.isDeleted) continue;
        if (remoteKeySet.has(`${scope}::${st.entityKey}`)) continue;
        const exported = await adapter.exportEntity(st.entityKey);
        if (!exported) continue;
        pushOps.push({
          opId: randomUUID(),
          originNodeId: cfg.nodeId,
          scope,
          entityKey: st.entityKey,
          opType: OP_TYPES.UPSERT,
          hlcTs: st.lastHlcTs === BASELINE_HLC ? hlc.now() : st.lastHlcTs,
          contentHash: st.contentHash,
          payloadGzB64: compressPayloadToB64(exported),
        });
      }
    }

    if (pushOps.length > 0) {
      for (let i = 0; i < pushOps.length; i += 25) {
        await peerClient.pushOps(peer.peerUrl, pushOps.slice(i, i + 25));
      }
    }

    stateStore.updatePeerCursor(peer.peerUrl, Number(manifestResp.latestSeq || 0));
    stateStore.updatePeerStatus(peer.peerUrl, {
      status: 'connected',
      peerNodeId: manifestResp.nodeId || peer.peerNodeId,
      peerName: manifestResp.nodeName || peer.peerName,
      lastError: null,
      lastSeenAt: new Date().toISOString(),
      lastReconciledAt: new Date().toISOString(),
    });

    logAudit('INFO', 'RECONCILED', peerCtx.peerName, `Initial reconcile complete: pulled=${totalApplied}, pushed=${pushOps.length}`);
    return { pulled: totalApplied, pushed: pushOps.length };
  }

  async function syncWithSinglePeer(peer, { forceReconcile = false } = {}) {
    const cfg = stateStore.getConfig();
    if (!cfg.enabled || !cfg.hasSecret) {
      return { peerUrl: peer.peerUrl, ok: false, error: 'LAN Sync is disabled or secret not set.' };
    }

    try {
      const hs = await peerClient.handshake(peer.peerUrl);
      if (hs.nodeId === cfg.nodeId) {
        return { peerUrl: peer.peerUrl, ok: false, error: 'Peer points to this same PC.' };
      }

      const peerIdentityChanged = Boolean(
        (peer.peerNodeId && hs.nodeId && peer.peerNodeId !== hs.nodeId) ||
        (Number(peer.lastRemoteSeq || 0) > Number(hs.latestSeq || 0)),
      );

      if (peerIdentityChanged) {
        stateStore.updatePeerCursor(peer.peerUrl, 0);
        logAudit(
          'INFO',
          'PEER_RESET_DETECTED',
          hs.nodeName || peer.peerUrl,
          `Peer ${peer.peerUrl} reset detected (nodeId ${peer.peerNodeId || 'none'} -> ${hs.nodeId}, seq ${Number(peer.lastRemoteSeq || 0)} -> ${Number(hs.latestSeq || 0)}); triggering full reconcile.`,
        );
      }

      const updatedPeer = stateStore.updatePeerStatus(peer.peerUrl, {
        status: 'connected',
        peerNodeId: hs.nodeId,
        peerName: hs.nodeName,
        lastError: null,
        lastSeenAt: new Date().toISOString(),
        ...(peerIdentityChanged ? { lastReconciledAt: null } : {}),
      }) || peer;

      let reconciled = null;
      if (forceReconcile || peerIdentityChanged || !updatedPeer.lastReconciledAt) {
        reconciled = await reconcilePeerState(updatedPeer);
      }

      // Pull incremental ops since lastRemoteSeq
      let pulledApplied = 0;
      let cursor = stateStore.getPeer(peer.peerUrl)?.lastRemoteSeq || 0;
      const scopes = enabledScopesList(cfg);

      for (let round = 0; round < 20; round++) {
        const pullResp = await peerClient.pullOps(peer.peerUrl, {
          sinceSeq: cursor,
          limit: SYNC_LIMITS.MAX_BATCH_OPS,
          scopes,
        });
        const ops = Array.isArray(pullResp.ops) ? pullResp.ops : [];
        if (ops.length === 0) {
          if (Number(pullResp.latestSeq) > cursor) {
            stateStore.updatePeerCursor(peer.peerUrl, Number(pullResp.latestSeq));
          }
          break;
        }
        const peerCtx = {
          remoteIp: peer.peerUrl,
          peerNodeId: hs.nodeId,
          peerName: hs.nodeName,
        };
        const res = await withLock(() => applyIncomingOpsLocked(peerCtx, ops));
        pulledApplied += res?.applied?.length || 0;
        const maxSeq = ops.reduce((m, o) => Math.max(m, Number(o.seq || 0)), cursor);
        cursor = maxSeq;
        stateStore.updatePeerCursor(peer.peerUrl, cursor);

        // Transitive mesh relay to other peers (for 3+ teammates on same Wi-Fi)
        if (res?.applied?.length > 0) {
          const appliedIds = new Set(res.applied.map((a) => a.opId));
          const relayOps = ops.filter((o) => appliedIds.has(o.opId));
          if (relayOps.length > 0) {
            await pushOpsToPeers(relayOps, hs.nodeId);
          }
        }

        if (ops.length < SYNC_LIMITS.MAX_BATCH_OPS) break;
      }

      return {
        peerUrl: peer.peerUrl,
        peerName: hs.nodeName,
        ok: true,
        reconciled,
        pulledApplied,
      };
    } catch (err) {
      const msg = String(err?.message || err);
      stateStore.updatePeerStatus(peer.peerUrl, {
        status: 'offline',
        lastError: msg.slice(0, 300),
      });
      return { peerUrl: peer.peerUrl, ok: false, error: msg };
    }
  }

  async function runLocalScanAndPush({ force = false } = {}) {
    if (closed) return [];
    const cfg = stateStore.getConfig();
    if (!cfg.enabled || !cfg.hasSecret) return [];
    const ops = await withLock(() => scanLocalChangesLocked({ force }));
    if (ops && ops.length > 0) {
      await pushOpsToPeers(ops);
    }
    return ops || [];
  }

  async function syncAllPeers({ forceReconcile = false } = {}) {
    if (closed) return { ok: false, localOps: 0, peers: [] };
    const localOps = await runLocalScanAndPush({ force: true });
    const peers = stateStore.listPeers().filter((p) => p.enabled);
    const peerResults = [];
    for (const p of peers) {
      peerResults.push(await syncWithSinglePeer(p, { forceReconcile }));
    }
    emitUiEvent('sync-cycle', { localOps: localOps.length, peers: peerResults });
    return { ok: true, localOps: localOps.length, peers: peerResults };
  }

  function startTimers() {
    stopTimers();
    const cfg = stateStore.getConfig();
    if (!cfg.enabled || !cfg.hasSecret) return;

    scanTimer = setInterval(() => {
      runLocalScanAndPush({ force: false }).catch(() => {});
    }, SYNC_LIMITS.LOCAL_SCAN_INTERVAL_MS);
    if (typeof scanTimer.unref === 'function') scanTimer.unref();

    pullTimer = setInterval(() => {
      const peers = stateStore.listPeers().filter((p) => p.enabled);
      Promise.allSettled(peers.map((p) => syncWithSinglePeer(p, { forceReconcile: false }))).catch(() => {});
    }, SYNC_LIMITS.PEER_PULL_INTERVAL_MS);
    if (typeof pullTimer.unref === 'function') pullTimer.unref();
  }

  function stopTimers() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (pullTimer) {
      clearInterval(pullTimer);
      pullTimer = null;
    }
  }

  async function applyRuntimeLifecycle() {
    const cfg = stateStore.getConfig();
    if (cfg.enabled && cfg.hasSecret) {
      // Seed local baselines immediately before opening LAN listener
      await withLock(async () => {
        for (const s of enabledScopesList(cfg)) {
          await ensureBaselineForScope(s);
        }
      });
      if (peerServer) await peerServer.start();
      if (udpDiscovery) udpDiscovery.start();
      startTimers();
    } else {
      stopTimers();
      if (udpDiscovery) udpDiscovery.stop();
      if (peerServer) await peerServer.stop();
    }
    emitUiEvent('status-changed', { status: getStatus() });
  }

  function getStatus() {
    const cfg = stateStore.getConfig();
    const lanAddresses = getLocalAddresses();
    const serverStatus = peerServer ? peerServer.getStatus() : { listening: false, port: null, error: null };
    const peers = stateStore.listPeers();
    return {
      ok: true,
      nodeId: cfg.nodeId,
      nodeName: cfg.nodeName,
      enabled: cfg.enabled,
      hasSecret: cfg.hasSecret,
      syncPort: cfg.syncPort,
      discoveryEnabled: cfg.discoveryEnabled,
      discoveryPort: cfg.discoveryPort,
      autoAddDiscovered: cfg.autoAddDiscovered,
      scopes: cfg.scopes,
      listener: serverStatus,
      discoveryRunning: udpDiscovery ? udpDiscovery.isRunning() : false,
      localAddresses: lanAddresses.map((a) => ({
        ...a,
        peerUrl: `http://${a.address}:${cfg.syncPort}`,
      })),
      latestSeq: stateStore.getLatestSeq(),
      peers,
      discoveredPeers: [...discoveredPeers.values()],
      recentAudit: stateStore.listAudit(30),
    };
  }

  // Incoming Peer HTTP Server Handlers
  const peerHandlers = {
    async onHandshake(peerCtx) {
      const cfg = stateStore.getConfig();
      return {
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
        scopes: enabledScopesList(cfg),
        latestSeq: stateStore.getLatestSeq(),
      };
    },

    async onPullOps(_peerCtx, { sinceSeq, limit, scopes }) {
      await withLock(() => scanLocalChangesLocked({ force: false }));
      const cfg = stateStore.getConfig();
      const allowed = enabledScopesList(cfg);
      const effectiveScopes = Array.isArray(scopes) && scopes.length
        ? scopes.filter((s) => allowed.includes(s))
        : allowed;
      const ops = stateStore.getOpsSince(sinceSeq, limit, effectiveScopes);
      return {
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
        latestSeq: stateStore.getLatestSeq(),
        ops,
      };
    },

    async onPushOps(peerCtx, body) {
      const cfg = stateStore.getConfig();
      const ops = Array.isArray(body?.ops) ? body.ops : [];
      if (ops.length > SYNC_LIMITS.MAX_BATCH_OPS) {
        const err = new Error(`Batch exceeds max ${SYNC_LIMITS.MAX_BATCH_OPS} ops.`);
        err.status = 400;
        throw err;
      }
      const res = await withLock(() => applyIncomingOpsLocked(peerCtx, ops));

      // Transitive mesh relay to OTHER peers on the same Wi-Fi
      if (res?.applied?.length > 0) {
        const appliedIds = new Set(res.applied.map((a) => a.opId));
        const relayOps = ops.filter((o) => appliedIds.has(o.opId));
        if (relayOps.length > 0) {
          pushOpsToPeers(relayOps, peerCtx.peerNodeId).catch(() => {});
        }
      }

      return {
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
        appliedCount: res?.applied?.length || 0,
        skippedCount: res?.skipped?.length || 0,
        errorCount: res?.errors?.length || 0,
        errors: res?.errors || [],
      };
    },

    async onManifest(_peerCtx, { scopes }) {
      await withLock(() => scanLocalChangesLocked({ force: true }));
      const cfg = stateStore.getConfig();
      const allowed = enabledScopesList(cfg);
      const effectiveScopes = Array.isArray(scopes) && scopes.length
        ? scopes.filter((s) => allowed.includes(s))
        : allowed;

      const items = [];
      for (const s of effectiveScopes) {
        for (const st of stateStore.listEntityStatesByScope(s)) {
          items.push({
            scope: st.scope,
            entityKey: st.entityKey,
            contentHash: st.contentHash,
            lastHlcTs: st.lastHlcTs,
            originNodeId: st.originNodeId,
            isDeleted: st.isDeleted,
          });
        }
      }
      return {
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
        latestSeq: stateStore.getLatestSeq(),
        items,
      };
    },

    async onFetchEntities(_peerCtx, body) {
      const cfg = stateStore.getConfig();
      const allowed = new Set(enabledScopesList(cfg));
      const requested = Array.isArray(body?.items) ? body.items.slice(0, 50) : [];
      const entities = [];

      for (const req of requested) {
        if (!req || !allowed.has(req.scope) || typeof req.entityKey !== 'string') continue;
        const adapter = adapterMap.get(req.scope);
        if (!adapter) continue;
        const exported = await adapter.exportEntity(req.entityKey);
        if (!exported) continue;
        const st = stateStore.getEntityState(req.scope, req.entityKey);
        entities.push({
          scope: req.scope,
          entityKey: req.entityKey,
          contentHash: st?.contentHash || '',
          lastHlcTs: st?.lastHlcTs || BASELINE_HLC,
          originNodeId: st?.originNodeId || cfg.nodeId,
          payloadGzB64: compressPayloadToB64(exported),
        });
      }
      return {
        nodeId: cfg.nodeId,
        nodeName: cfg.nodeName,
        entities,
      };
    },
  };

  function handlePeerDiscovered(info) {
    discoveredPeers.set(info.peerUrl, { ...info, seenAt: new Date().toISOString() });
    const cfg = stateStore.getConfig();
    if (cfg.autoAddDiscovered) {
      const existing = stateStore.getPeer(info.peerUrl);
      if (!existing && stateStore.listPeers().length < SYNC_LIMITS.MAX_PEERS) {
        stateStore.upsertPeer({
          peerUrl: info.peerUrl,
          peerNodeId: info.peerNodeId,
          peerName: info.peerName,
          enabled: true,
          autoDiscovered: true,
        });
        logAudit('INFO', 'PEER_DISCOVERED', info.peerName, `Auto-added Wi-Fi peer ${info.peerUrl}`);
        emitUiEvent('peer-discovered', info);
        // Trigger initial sync with newly discovered peer
        const peer = stateStore.getPeer(info.peerUrl);
        if (peer) syncWithSinglePeer(peer, { forceReconcile: false }).catch(() => {});
      }
    }
  }

  return {
    peerHandlers,
    handlePeerDiscovered,
    emitter,

    async start() {
      await applyRuntimeLifecycle();
    },

    getStatus,

    async updateConfig(patch = {}) {
      const cleanPatch = {};
      if (patch.nodeName !== undefined) {
        const v = validateNodeName(patch.nodeName);
        if (!v.ok) throw Object.assign(new Error(v.reason), { status: 400 });
        cleanPatch.nodeName = v.name;
      }
      if (patch.syncPort !== undefined) {
        const v = validatePort(patch.syncPort);
        if (!v.ok) throw Object.assign(new Error(v.reason), { status: 400 });
        cleanPatch.syncPort = v.port;
      }
      if (patch.discoveryPort !== undefined) {
        const v = validatePort(patch.discoveryPort);
        if (!v.ok) throw Object.assign(new Error(v.reason), { status: 400 });
        cleanPatch.discoveryPort = v.port;
      }
      if (patch.syncSecret !== undefined && patch.syncSecret !== '') {
        const v = validateSyncSecret(patch.syncSecret);
        if (!v.ok) throw Object.assign(new Error(v.reason), { status: 400 });
        cleanPatch.syncSecret = v.secret;
      }
      if (typeof patch.enabled === 'boolean') cleanPatch.enabled = patch.enabled;
      if (typeof patch.discoveryEnabled === 'boolean') cleanPatch.discoveryEnabled = patch.discoveryEnabled;
      if (typeof patch.autoAddDiscovered === 'boolean') cleanPatch.autoAddDiscovered = patch.autoAddDiscovered;
      if (patch.scopes && typeof patch.scopes === 'object') cleanPatch.scopes = patch.scopes;

      const current = stateStore.getConfig();
      const willEnable = cleanPatch.enabled !== undefined ? cleanPatch.enabled : current.enabled;
      const effectiveSecret = cleanPatch.syncSecret !== undefined ? cleanPatch.syncSecret : current.syncSecret;
      if (willEnable && (!effectiveSecret || effectiveSecret.length < SYNC_LIMITS.MIN_SECRET_LENGTH)) {
        throw Object.assign(new Error(`Set a Shared Sync Secret (min ${SYNC_LIMITS.MIN_SECRET_LENGTH} chars) before enabling Wi-Fi Sync.`), { status: 400 });
      }

      stateStore.saveConfig(cleanPatch);
      logAudit('INFO', 'CONFIG_UPDATED', null, `enabled=${willEnable}, port=${cleanPatch.syncPort || current.syncPort}`);
      await applyRuntimeLifecycle();
      return getStatus();
    },

    async addPeer({ peerUrl, peerName = '', enabled = true }) {
      const check = validatePeerUrl(peerUrl);
      if (!check.ok) throw Object.assign(new Error(check.reason), { status: 400 });
      if (stateStore.listPeers().length >= SYNC_LIMITS.MAX_PEERS && !stateStore.getPeer(check.normalizedUrl)) {
        throw Object.assign(new Error(`Maximum peer limit (${SYNC_LIMITS.MAX_PEERS}) reached.`), { status: 400 });
      }
      const peer = stateStore.upsertPeer({
        peerUrl: check.normalizedUrl,
        peerName: String(peerName || '').trim().slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH),
        enabled: Boolean(enabled),
        autoDiscovered: false,
      });
      logAudit('INFO', 'PEER_ADDED', peer.peerName || peer.peerUrl, `Added Wi-Fi peer ${peer.peerUrl}`);
      emitUiEvent('peers-changed', { peers: stateStore.listPeers() });

      let syncResult = null;
      const cfg = stateStore.getConfig();
      if (cfg.enabled && cfg.hasSecret && peer.enabled) {
        syncResult = await syncWithSinglePeer(peer, { forceReconcile: false });
      }
      return { ok: true, peer: stateStore.getPeer(peer.peerUrl), syncResult };
    },

    removePeer(peerUrl) {
      const check = validatePeerUrl(peerUrl);
      const key = check.ok ? check.normalizedUrl : String(peerUrl || '').trim();
      const removed = stateStore.removePeer(key);
      if (removed) {
        logAudit('INFO', 'PEER_REMOVED', key, `Removed Wi-Fi peer ${key}`);
        emitUiEvent('peers-changed', { peers: stateStore.listPeers() });
      }
      return { ok: true, removed };
    },

    async syncNow({ forceReconcile = false } = {}) {
      return syncAllPeers({ forceReconcile });
    },

    async scanNow() {
      return runLocalScanAndPush({ force: true });
    },

    async close() {
      closed = true;
      stopTimers();
      if (udpDiscovery) udpDiscovery.stop();
      if (peerServer) await peerServer.stop();
      stateStore.close();
    },
  };
}
