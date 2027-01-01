// End-to-End Verification for MERGE AI SCADA High Availability & N-Node Redundancy:
//   1. Exported ZIP & IEC 62443 Security Audit (assertSafeExportEntries, required HA files, ZERO secrets)
//   2. True Exported Dual-Node Standalone Boot Test (2 isolated extracted ZIP dirs + exported Witness Server)
//      - Leader election (node-a ACTIVE_LEADER, node-b STANDBY_READY)
//      - Strict Peer-Origin CORS allowlist (allows peer origin, blocks evil.example.com)
//      - RBAC fail-closed (401 on unauthenticated /status) & HMAC fail-closed (401 on unsigned /peer/heartbeat)
//      - Hard kill node-a -> automatic node-b takeover as ACTIVE_LEADER with incremented epoch
//   3. Native HMI Failover Controller (`clientFailover.js`) unit assertions:
//      - 3-node automatic GET failover
//      - Read-only standby load balancing + leader fallback
//      - Command-in-Flight Safety (NEVER blindly retries timed-out/5xx PLC write POST)
//      - Safe 409 REDUNDANCY_WRITE_FENCED redirect (allows cluster node, rejects untrusted origin)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  assertSafeExportEntries,
  buildRunnableProjectZip,
} from '../modules/_core/exportRuntimeZip.mjs';
import {
  extractZipBuffer,
  listZipEntries,
} from '../modules/_core/zipBuilder.mjs';
import {
  createFailoverController,
} from '../modules/redundancy/clientFailover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function pollUntil(label, fn, { timeoutMs = 20000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  let lastVal = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
      lastVal = val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${label} after ${timeoutMs}ms (lastVal=${JSON.stringify(lastVal)}, lastErr=${lastErr?.message || 'none'})`
  );
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, headers: res.headers, text, json };
}

function terminateChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const onDone = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once('exit', onDone);
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve();
    }, 3000);
    timer.unref?.();
    try {
      child.kill('SIGKILL');
    } catch {
      try {
        child.kill();
      } catch {}
    }
  });
}

async function removeDirWithRetries(dirPath, retries = 8) {
  for (let i = 0; i < retries; i += 1) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === retries - 1) return;
      await sleep(250);
    }
  }
}

async function run() {
  let passed = 0;
  async function step(name, fn) {
    const t0 = Date.now();
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  }

  console.log('\n=== MERGE AI SCADA Redundancy Phase 4 E2E Verification ===\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'merge-ha-e2e-'));
  const spawnedChildren = [];
  const createdJunctions = [];

  try {
    // Allocate 3 ephemeral local ports BEFORE zipping so exported project.json is identical on both nodes
    const [portA, portB, witnessPort] = await Promise.all([
      allocateFreePort(),
      allocateFreePort(),
      allocateFreePort(),
    ]);

    const clusterSecret = `e2e-cluster-secret-${crypto.randomBytes(16).toString('hex')}`;
    const witnessSecret = `e2e-witness-secret-${crypto.randomBytes(16).toString('hex')}`;
    const decoyInjectedSecret = `DECOY_LEAK_MUST_BE_STRIPPED_${crypto.randomBytes(10).toString('hex')}`;

    const urlA = `http://127.0.0.1:${portA}`;
    const urlB = `http://127.0.0.1:${portB}`;
    const witnessUrl = `http://127.0.0.1:${witnessPort}/api/witness/vote`;

    let exportedZipBuffer = null;

    // -------------------------------------------------------------------------
    // 1. ZIP Export & IEC 62443 Security Audit
    // -------------------------------------------------------------------------
    await step('1. ZIP Export & IEC 62443 Security Audit (2 nodes + http-witness)', async () => {
      const featureConfig = {
        preset: 'custom',
        modules: {
          'real-time-overview': true,
          alarms: true,
          historian: true,
          trends: true,
          redundancy: true,
        },
        redundancy: {
          enabled: true,
          mode: 'hot-standby',
          clusterId: 'e2e-ha-cluster',
          heartbeatIntervalMs: 300,
          failoverTimeoutMs: 1200,
          failbackPolicy: 'manual',
          failbackHoldDownMs: 10000,
          clockDriftWarnMs: 2000,
          pollingPolicy: 'active-only',
          dbTopology: 'local-sqlite-replicated',
          secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
          // Intentionally inject secret fields to verify stripSecretsForExport + assertSafeExportEntries
          clusterSecret: decoyInjectedSecret,
          witnessSecret: decoyInjectedSecret,
          nodes: [
            {
              id: 'node-a',
              name: 'SCADA Primary A',
              priority: 10,
              baseUrl: urlA,
            },
            {
              id: 'node-b',
              name: 'SCADA Standby B',
              priority: 20,
              baseUrl: urlB,
            },
          ],
          witness: {
            mode: 'http-witness',
            url: witnessUrl,
            timeoutMs: 1000,
            secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
          },
          clientLoadBalancing: {
            routeReadOnlyToStandby: true,
          },
        },
      };

      const exported = await buildRunnableProjectZip({
        projectRoot: PROJECT_ROOT,
        project: {
          id: 'e2e-ha-plant-01',
          name: 'E2E HA Substation SCADA',
          type: 'industrial',
          designMode: 'modular',
        },
        commConfig: { version: 1, devices: [], mappings: [] },
        deviceConfigs: [],
        featureConfig,
        exportMode: 'standard',
      });

      assert.ok(Buffer.isBuffer(exported.zipBuffer) && exported.zipBuffer.length > 0, 'ZIP buffer must be non-empty');
      exportedZipBuffer = exported.zipBuffer;

      const entries = listZipEntries(exportedZipBuffer);
      const names = new Set(entries.map((e) => e.name));

      const requiredEntries = [
        'modules/redundancy/clientFailover.js',
        'modules/redundancy/ui.js',
        'modules/redundancy/transport/witnessServer.mjs',
        'START_WITNESS.cmd',
        'start-witness.sh',
        'server/runtime-server.mjs',
        'public/index.html',
        'public/js/runtime-app.js',
        'project.json',
        '.env.example',
      ];
      for (const reqName of requiredEntries) {
        assert.ok(names.has(reqName), `Expected ZIP entry "${reqName}" to be present`);
      }

      // Extract once to audit exact file contents & run assertSafeExportEntries directly
      const auditDir = path.join(tmpRoot, 'audit-extract');
      const extracted = extractZipBuffer(exportedZipBuffer, auditDir);
      const auditEntries = extracted.files.map((rel) => ({
        name: rel,
        data: readFileSync(path.join(auditDir, rel)),
      }));
      const projectJsonText = readFileSync(path.join(auditDir, 'project.json'), 'utf8');
      const envExampleText = readFileSync(path.join(auditDir, '.env.example'), 'utf8');
      const indexHtmlText = readFileSync(path.join(auditDir, 'public', 'index.html'), 'utf8');
      const runtimeAppJsText = readFileSync(path.join(auditDir, 'public', 'js', 'runtime-app.js'), 'utf8');

      assert.doesNotThrow(
        () => assertSafeExportEntries(auditEntries, projectJsonText),
        'assertSafeExportEntries must pass cleanly on exported HA ZIP'
      );

      // Assert ZERO secrets in project.json or .env.example
      assert.equal(projectJsonText.includes(decoyInjectedSecret), false, 'project.json must NEVER contain secret values');
      assert.equal(projectJsonText.includes(clusterSecret), false, 'project.json must NEVER contain clusterSecret');
      assert.equal(projectJsonText.includes(witnessSecret), false, 'project.json must NEVER contain witnessSecret');
      assert.equal(projectJsonText.includes('"clusterSecret"'), false, 'project.json must strip clusterSecret key');
      assert.equal(projectJsonText.includes('"witnessSecret"'), false, 'project.json must strip witnessSecret key');

      assert.match(envExampleText, /^REDUNDANCY_CLUSTER_SECRET=\s*$/m, '.env.example must keep REDUNDANCY_CLUSTER_SECRET empty');
      assert.match(envExampleText, /^REDUNDANCY_WITNESS_SECRET=\s*$/m, '.env.example must keep REDUNDANCY_WITNESS_SECRET empty');
      assert.equal(envExampleText.includes(decoyInjectedSecret), false, '.env.example must NEVER contain secret values');

      // Verify runtime shell embeds persistent WinCC HA status bar hooks & dynamic clientFailover loader
      assert.ok(indexHtmlText.includes('id="rtRedundancyPill"'), 'public/index.html must include #rtRedundancyPill');
      assert.ok(indexHtmlText.includes('id="rtRedundancyStatusSeg"'), 'public/index.html must include #rtRedundancyStatusSeg');
      assert.ok(runtimeAppJsText.includes('/modules/redundancy/clientFailover.js'), 'runtime-app.js must dynamically import clientFailover.js');
      assert.ok(runtimeAppJsText.includes('installRedundancyClientFailover'), 'runtime-app.js must invoke installRedundancyClientFailover');
    });

    // -------------------------------------------------------------------------
    // 2. True Exported Dual-Node Standalone Boot & Automatic Failover Test
    // -------------------------------------------------------------------------
    await step('2. True Exported Dual-Node Standalone Boot, Security Enforcement & Live Failover', async () => {
      const nodeADir = path.join(tmpRoot, 'node-a-dir');
      const nodeBDir = path.join(tmpRoot, 'node-b-dir');

      extractZipBuffer(exportedZipBuffer, nodeADir);
      extractZipBuffer(exportedZipBuffer, nodeBDir);

      // Link workspace node_modules via Windows junction (fallback to Node 24 registerHooks + NODE_PATH if sandbox restricts reparse points)
      const rootNodeModules = path.join(PROJECT_ROOT, 'node_modules');
      let useNodePathFallback = false;
      if (existsSync(rootNodeModules)) {
        const linkType = process.platform === 'win32' ? 'junction' : 'dir';
        for (const dir of [nodeADir, nodeBDir]) {
          const nmLink = path.join(dir, 'node_modules');
          try {
            symlinkSync(rootNodeModules, nmLink, linkType);
            createdJunctions.push(nmLink);
          } catch (err) {
            if (err?.code === 'EPERM' || err?.code === 'EACCES') {
              useNodePathFallback = true;
            } else {
              throw err;
            }
          }
        }
      }

      let extraNodeArgs = [];
      let sharedNodeEnv = {};
      if (useNodePathFallback) {
        const hookPath = path.join(tmpRoot, 'nm-resolve-hook.mjs');
        await fs.writeFile(
          hookPath,
          [
            "import { registerHooks } from 'node:module';",
            "import { pathToFileURL } from 'node:url';",
            'const fallbackParent = pathToFileURL(process.env.TEST_NM_PARENT_FILE).href;',
            'registerHooks({',
            '  resolve(specifier, context, nextResolve) {',
            '    try {',
            '      return nextResolve(specifier, context);',
            '    } catch (err) {',
            "      if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:') && !specifier.startsWith('file:')) {",
            '        return nextResolve(specifier, { ...context, parentURL: fallbackParent });',
            '      }',
            '      throw err;',
            '    }',
            '  },',
            '});',
            '',
          ].join('\n'),
          'utf8'
        );
        extraNodeArgs = ['--import', pathToFileURL(hookPath).href];
        sharedNodeEnv = {
          NODE_PATH: rootNodeModules,
          TEST_NM_PARENT_FILE: path.join(PROJECT_ROOT, 'package.json'),
        };
      }

      const logs = { witness: '', nodeA: '', nodeB: '' };

      // 2a. Spawn exported Witness Server from extracted ZIP
      const witnessProc = spawn(
        process.execPath,
        [path.join('modules', 'redundancy', 'transport', 'witnessServer.mjs')],
        {
          cwd: nodeADir,
          env: {
            ...process.env,
            WITNESS_HOST: '127.0.0.1',
            REDUNDANCY_WITNESS_PORT: String(witnessPort),
            REDUNDANCY_WITNESS_SECRET: witnessSecret,
            WITNESS_TTL_MS: '2500',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      spawnedChildren.push(witnessProc);
      witnessProc.stdout.on('data', (d) => { logs.witness += d.toString(); });
      witnessProc.stderr.on('data', (d) => { logs.witness += d.toString(); });

      await pollUntil('witness server health', async () => {
        const res = await fetchJson(`http://127.0.0.1:${witnessPort}/api/witness/health`);
        return res.status === 200 && res.json?.ok === true ? res.json : null;
      }, { timeoutMs: 10000, intervalMs: 150 });

      // 2b. Spawn TWO real standalone runtime servers from the EXACT SAME exported ZIP
      const nodeAProc = spawn(
        process.execPath,
        [...extraNodeArgs, path.join('server', 'runtime-server.mjs')],
        {
          cwd: nodeADir,
          env: {
            ...process.env,
            ...sharedNodeEnv,
            HOST: '127.0.0.1',
            PORT: String(portA),
            REDUNDANCY_NODE_ID: 'node-a',
            REDUNDANCY_CLUSTER_SECRET: clusterSecret,
            REDUNDANCY_WITNESS_SECRET: witnessSecret,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      spawnedChildren.push(nodeAProc);
      nodeAProc.stdout.on('data', (d) => { logs.nodeA += d.toString(); });
      nodeAProc.stderr.on('data', (d) => { logs.nodeA += d.toString(); });

      const nodeBProc = spawn(
        process.execPath,
        [...extraNodeArgs, path.join('server', 'runtime-server.mjs')],
        {
          cwd: nodeBDir,
          env: {
            ...process.env,
            ...sharedNodeEnv,
            HOST: '127.0.0.1',
            PORT: String(portB),
            REDUNDANCY_NODE_ID: 'node-b',
            REDUNDANCY_CLUSTER_SECRET: clusterSecret,
            REDUNDANCY_WITNESS_SECRET: witnessSecret,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      spawnedChildren.push(nodeBProc);
      nodeBProc.stdout.on('data', (d) => { logs.nodeB += d.toString(); });
      nodeBProc.stderr.on('data', (d) => { logs.nodeB += d.toString(); });

      // 2c. Poll until node-a is ACTIVE_LEADER and node-b is STANDBY_READY
      let initialHealthA = null;
      let initialHealthB = null;
      try {
        const converged = await pollUntil('node-a ACTIVE_LEADER & node-b STANDBY_READY', async () => {
          const [resA, resB] = await Promise.all([
            fetchJson(`${urlA}/api/modules/redundancy/health`),
            fetchJson(`${urlB}/api/modules/redundancy/health`),
          ]);
          if (resA.status !== 200 || resB.status !== 200) return null;
          if (resA.json?.state === 'ACTIVE_LEADER' && resB.json?.state === 'STANDBY_READY') {
            return { a: resA.json, b: resB.json };
          }
          return null;
        }, { timeoutMs: 20000, intervalMs: 250 });

        initialHealthA = converged.a;
        initialHealthB = converged.b;
      } catch (err) {
        console.error('--- Witness Logs ---\n', logs.witness);
        console.error('--- Node A Logs ---\n', logs.nodeA);
        console.error('--- Node B Logs ---\n', logs.nodeB);
        throw err;
      }

      assert.equal(initialHealthA.enabled, true);
      assert.equal(initialHealthA.nodeId, 'node-a');
      assert.equal(initialHealthA.state, 'ACTIVE_LEADER');
      assert.equal(initialHealthA.leaderNodeId, 'node-a');
      assert.equal(initialHealthA.routeReadOnlyToStandby, true);
      assert.ok(Array.isArray(initialHealthA.nodes) && initialHealthA.nodes.length === 2, '/health must expose N configured nodes for clientFailover');

      assert.equal(initialHealthB.enabled, true);
      assert.equal(initialHealthB.nodeId, 'node-b');
      assert.equal(initialHealthB.state, 'STANDBY_READY');
      assert.equal(initialHealthB.leaderNodeId, 'node-a');

      const initialEpoch = Number(initialHealthA.epoch);
      assert.ok(initialEpoch >= 1, `Expected initial epoch >= 1, got ${initialEpoch}`);

      // Verify static serving of clientFailover.js on exported runtime-server.mjs
      const jsRes = await fetch(`${urlA}/modules/redundancy/clientFailover.js`);
      assert.equal(jsRes.status, 200, 'GET /modules/redundancy/clientFailover.js must return 200');
      const jsCt = jsRes.headers.get('content-type') || '';
      assert.ok(jsCt.includes('javascript'), `Expected JavaScript content-type, got "${jsCt}"`);
      const jsBody = await jsRes.text();
      assert.ok(jsBody.includes('createFailoverController'), 'Served clientFailover.js must contain createFailoverController');

      // 2d. Verify Strict Peer-Origin CORS
      const corsGood = await fetchJson(`${urlA}/api/modules/redundancy/health`, {
        headers: { Origin: urlB },
      });
      assert.equal(corsGood.status, 200);
      assert.equal(
        corsGood.headers.get('access-control-allow-origin'),
        urlB,
        'Configured peer origin must receive exact Access-Control-Allow-Origin'
      );
      assert.equal(
        corsGood.headers.get('access-control-allow-credentials'),
        'true',
        'Configured peer origin must receive Access-Control-Allow-Credentials: true'
      );

      const corsEvil = await fetchJson(`${urlA}/api/modules/redundancy/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(corsEvil.status, 200);
      assert.equal(
        corsEvil.headers.get('access-control-allow-origin'),
        null,
        'Untrusted origin https://evil.example.com must NOT receive Access-Control-Allow-Origin'
      );

      // 2e. Verify RBAC Fail-Closed on /status (unauthenticated -> 401)
      const unauthStatus = await fetchJson(`${urlA}/api/modules/redundancy/status`);
      assert.equal(unauthStatus.status, 401, `Expected 401 on unauthenticated /status, got ${unauthStatus.status}`);
      assert.equal(unauthStatus.json?.ok, false);

      // 2f. Verify HMAC Fail-Closed on /peer/heartbeat (unsigned -> 401)
      const unsignedHb = await fetchJson(`${urlA}/api/modules/redundancy/peer/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId: 'node-b', epoch: 999, state: 'ACTIVE_LEADER' }),
      });
      assert.equal(unsignedHb.status, 401, `Expected 401 on unsigned /peer/heartbeat, got ${unsignedHb.status}`);
      assert.equal(unsignedHb.json?.ok, false);

      // 2g. Hard-kill node-a -> verify node-b automatically takes over as ACTIVE_LEADER with incremented epoch!
      await terminateChild(nodeAProc);

      const failoverHealthB = await pollUntil('node-b automatic failover to ACTIVE_LEADER', async () => {
        const resB = await fetchJson(`${urlB}/api/modules/redundancy/health`);
        if (resB.status === 200 && resB.json?.state === 'ACTIVE_LEADER' && Number(resB.json?.epoch) > initialEpoch) {
          return resB.json;
        }
        return null;
      }, { timeoutMs: 15000, intervalMs: 200 });

      assert.equal(failoverHealthB.nodeId, 'node-b');
      assert.equal(failoverHealthB.state, 'ACTIVE_LEADER');
      assert.equal(failoverHealthB.leaderNodeId, 'node-b');
      assert.ok(
        Number(failoverHealthB.epoch) > initialEpoch,
        `Expected node-b epoch (${failoverHealthB.epoch}) > initialEpoch (${initialEpoch})`
      );
    });

    // -------------------------------------------------------------------------
    // 3. clientFailover.js Controller Unit Assertions (N=3 Nodes)
    // -------------------------------------------------------------------------
    await step('3a. clientFailover: Automatic GET failover across 3 nodes on leader network error', async () => {
      const originA = 'http://10.0.0.1:4800';
      const originB = 'http://10.0.0.2:4800';
      const originC = 'http://10.0.0.3:4800';

      const calls = [];
      const switches = [];

      const mockFetch = async (url, init) => {
        calls.push({ url, init });
        if (url.startsWith(originA)) {
          throw new TypeError('Failed to fetch: ECONNREFUSED');
        }
        if (url === `${originB}/api/modules/redundancy/health`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              enabled: true,
              nodeId: 'node-b',
              state: 'STANDBY_READY',
              leaderNodeId: 'node-c',
              epoch: 5,
            }),
          };
        }
        if (url === `${originC}/api/modules/redundancy/health`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              enabled: true,
              nodeId: 'node-c',
              state: 'ACTIVE_LEADER',
              leaderNodeId: 'node-c',
              epoch: 5,
            }),
          };
        }
        if (url === `${originC}/api/modules/alarms/active`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, servedBy: 'node-c', alarms: [] }),
          };
        }
        return { ok: false, status: 404, json: async () => ({ ok: false }) };
      };

      const ctrl = createFailoverController({
        initialOrigin: originA,
        fetchImpl: mockFetch,
        nodes: [
          { id: 'node-a', name: 'Node A', baseUrl: originA, status: 'ACTIVE_LEADER', role: 'leader' },
          { id: 'node-b', name: 'Node B', baseUrl: originB, status: 'STANDBY_READY', role: 'standby' },
          { id: 'node-c', name: 'Node C', baseUrl: originC, status: 'STANDBY_READY', role: 'standby' },
        ],
        probeTimeoutMs: 500,
        onSwitch: (evt) => switches.push(evt),
      });

      const res = await ctrl.fetch('/api/modules/alarms/active', { method: 'GET' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.servedBy, 'node-c');
      assert.equal(ctrl.getActiveOrigin(), originC);
      assert.equal(switches.length, 1);
      assert.equal(switches[0].fromOrigin, originA);
      assert.equal(switches[0].toOrigin, originC);
      assert.equal(switches[0].leaderNodeId, 'node-c');
      assert.equal(switches[0].epoch, 5);

      const retriedCall = calls.find((c) => c.url === `${originC}/api/modules/alarms/active`);
      assert.ok(retriedCall, 'Expected GET retry against node-c');
      assert.equal(retriedCall.init?.credentials, 'include', 'Cross-origin peer request must include credentials');
    });

    await step('3b. clientFailover: Read-only standby routing (N-node RR) + automatic leader fallback', async () => {
      const originA = 'http://10.0.0.1:4800';
      const originB = 'http://10.0.0.2:4800';
      const originC = 'http://10.0.0.3:4800';

      let failNodeC = false;
      const requestedUrls = [];

      const mockFetch = async (url, init) => {
        requestedUrls.push({ url, credentials: init?.credentials });
        if (failNodeC && url.startsWith(originC)) {
          throw new TypeError('Standby C unreachable');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, origin: new URL(url).origin }),
        };
      };

      const ctrl = createFailoverController({
        initialOrigin: originA,
        fetchImpl: mockFetch,
        routeReadOnlyToStandby: true,
        nodes: [
          { id: 'node-a', baseUrl: originA, status: 'ACTIVE_LEADER', role: 'leader' },
          { id: 'node-b', baseUrl: originB, status: 'STANDBY_READY', role: 'standby' },
          { id: 'node-c', baseUrl: originC, status: 'STANDBY_READY', role: 'standby' },
        ],
      });

      // 1st read-only trend GET -> node-b
      const r1 = await ctrl.fetch('/api/modules/trends/series?tag=T1', { method: 'GET' });
      assert.equal((await r1.json()).origin, originB);
      assert.equal(requestedUrls.at(-1).credentials, 'include');

      // 2nd read-only historian GET -> node-c (round-robin across N standbys)
      const r2 = await ctrl.fetch('/api/modules/historian/samples?tag=T1', { method: 'GET' });
      assert.equal((await r2.json()).origin, originC);

      // Non-analytics GET -> stays on leader node-a
      const r3 = await ctrl.fetch('/api/modules/alarms/active', { method: 'GET' });
      assert.equal((await r3.json()).origin, originA);

      // Next round-robin picks node-b, then node-c fails -> must automatically fall back to leader node-a!
      await ctrl.fetch('/api/modules/reports/summary', { method: 'GET' }); // node-b
      failNodeC = true;
      const rFallback = await ctrl.fetch('/api/modules/trends/series?tag=T2', { method: 'GET' });
      assert.equal((await rFallback.json()).origin, originA, 'Failed standby GET must fall back cleanly to leader');
    });

    await step('3c. clientFailover: Command-in-Flight Safety (NEVER blindly retries timed-out/503 PLC write POST)', async () => {
      const originA = 'http://10.0.0.1:4800';
      const originB = 'http://10.0.0.2:4800';

      let writeAttempts = 0;
      const mockFetch = async (url, init) => {
        if (url.endsWith('/api/communication/write')) {
          writeAttempts += 1;
          throw new Error('AbortError: PLC write timed out in flight');
        }
        if (url === `${originB}/api/modules/redundancy/health`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              enabled: true,
              nodeId: 'node-b',
              state: 'ACTIVE_LEADER',
              leaderNodeId: 'node-b',
              epoch: 7,
            }),
          };
        }
        throw new Error('Node A offline');
      };

      const ctrl = createFailoverController({
        initialOrigin: originA,
        fetchImpl: mockFetch,
        nodes: [
          { id: 'node-a', baseUrl: originA, status: 'ACTIVE_LEADER', role: 'leader' },
          { id: 'node-b', baseUrl: originB, status: 'STANDBY_READY', role: 'standby' },
        ],
      });

      await assert.rejects(
        () => ctrl.fetch('/api/communication/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mappingId: 'breaker-1', value: 1 }),
        }),
        /timed out in flight/i
      );

      assert.equal(writeAttempts, 1, 'Timed-out PLC write POST MUST NEVER be blindly retried!');
      assert.equal(ctrl.getActiveOrigin(), originB, 'Controller should still update activeOrigin to new leader for subsequent calls');

      // Also verify 503 on POST is NEVER blindly retried
      let post503Attempts = 0;
      const ctrl503 = createFailoverController({
        initialOrigin: originA,
        fetchImpl: async (url) => {
          if (url.endsWith('/api/communication/write')) {
            post503Attempts += 1;
            return { ok: false, status: 503, json: async () => ({ ok: false, error: 'Service Unavailable' }) };
          }
          if (url === `${originB}/api/modules/redundancy/health`) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, enabled: true, nodeId: 'node-b', state: 'ACTIVE_LEADER', leaderNodeId: 'node-b', epoch: 8 }),
            };
          }
          return { ok: false, status: 503, json: async () => ({ ok: false }) };
        },
        nodes: [
          { id: 'node-a', baseUrl: originA, status: 'ACTIVE_LEADER', role: 'leader' },
          { id: 'node-b', baseUrl: originB, status: 'STANDBY_READY', role: 'standby' },
        ],
      });
      const res503 = await ctrl503.fetch('/api/communication/write', { method: 'POST', body: '{}' });
      assert.equal(res503.status, 503);
      assert.equal(post503Attempts, 1, 'HTTP 503 write POST MUST NEVER be blindly retried!');
    });

    await step('3d. clientFailover: Explicit 409 REDUNDANCY_WRITE_FENCED safe redirect (allowed vs untrusted origin)', async () => {
      const originA = 'http://10.0.0.1:4800';
      const originB = 'http://10.0.0.2:4800';
      const evilOrigin = 'https://evil.attacker.example';

      const calls = [];
      let fenceTarget = originB;

      const mockFetch = async (url, init) => {
        calls.push({ url, method: init?.method, credentials: init?.credentials });
        if (url === `${originA}/api/communication/write`) {
          const payload = {
            ok: false,
            code: 'REDUNDANCY_WRITE_FENCED',
            ownerNodeId: 'node-b',
            ownerBaseUrl: fenceTarget,
          };
          return {
            ok: false,
            status: 409,
            clone() {
              return { json: async () => payload };
            },
            json: async () => payload,
          };
        }
        if (url === `${originB}/api/communication/write`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, writtenBy: 'node-b' }),
          };
        }
        throw new Error(`Unexpected request to ${url}`);
      };

      const ctrl = createFailoverController({
        initialOrigin: originA,
        fetchImpl: mockFetch,
        nodes: [
          { id: 'node-a', baseUrl: originA, status: 'STANDBY_READY', role: 'standby' },
          { id: 'node-b', baseUrl: originB, status: 'ACTIVE_LEADER', role: 'leader' },
        ],
      });

      // Allowed ownerBaseUrl in knownNodes -> safely redirects ONCE to node-b
      const okRes = await ctrl.fetch('/api/communication/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mappingId: 'valve-1', value: 42 }),
      });
      assert.equal(okRes.status, 200);
      assert.equal((await okRes.json()).writtenBy, 'node-b');
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, `${originB}/api/communication/write`);
      assert.equal(calls[1].credentials, 'include');

      // Untrusted / non-cluster ownerBaseUrl -> REJECTS redirect, returns original 409 untouched!
      calls.length = 0;
      fenceTarget = evilOrigin;
      const blockedRes = await ctrl.fetch('/api/communication/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mappingId: 'valve-1', value: 99 }),
      });
      assert.equal(blockedRes.status, 409, 'Untrusted ownerBaseUrl redirect must be rejected');
      assert.equal(calls.length, 1, 'Zero requests may be sent to untrusted/non-cluster origin');
      assert.equal(calls.some((c) => c.url.includes('evil.attacker.example')), false);

      // External URL & static assets pass straight through untouched
      const passCalls = [];
      const passCtrl = createFailoverController({
        initialOrigin: originA,
        fetchImpl: async (input) => {
          passCalls.push(input);
          return { ok: true, status: 200 };
        },
        nodes: [{ id: 'node-a', baseUrl: originA, status: 'ACTIVE_LEADER', role: 'leader' }],
      });
      await passCtrl.fetch('https://external.example/api/ping');
      await passCtrl.fetch('/modules/redundancy/ui.js');
      assert.deepEqual(passCalls, ['https://external.example/api/ping', '/modules/redundancy/ui.js']);
    });

    console.log(`\nALL ${passed} REDUNDANCY E2E & FAILOVER CHECKS PASSED!\n`);
  } finally {
    await Promise.all(spawnedChildren.map((child) => terminateChild(child)));
    await sleep(300);
    // Safely unlink junctions BEFORE removing temp root (never recurse into workspace node_modules!)
    for (const nmLink of createdJunctions) {
      if (!existsSync(nmLink)) continue;
      try {
        if (process.platform === 'win32') rmdirSync(nmLink);
        else unlinkSync(nmLink);
      } catch {
        try { unlinkSync(nmLink); } catch {}
      }
    }
    await removeDirWithRetries(tmpRoot);
  }
}

run().catch((err) => {
  console.error('\nREDUNDANCY E2E VERIFICATION FAILED:', err);
  process.exitCode = 1;
});
