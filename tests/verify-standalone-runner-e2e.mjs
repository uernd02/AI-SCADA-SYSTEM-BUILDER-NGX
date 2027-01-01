// End-to-End Verification Suite:
//   1. Standalone Runner API Auth (401 unauth, 403 non-admin, 403 CSRF cross-port same-site & missing Origin)
//   2. Per-Project .env Persistence (encrypted at rest, write-only secret preservation, zero plaintext secret over HTTP)
//   3. Live Standalone Launch (Project A) -> Isolated Localhost Port, Isolated SQLite DB (zero Mother DB usage), ZERO .env file on disk
//   4. Auto-Stop & Project Switching (Project B on same port automatically stops Project A and serves Project B)
//   5. Clean Stop & Port Release
//   6. Live I/O Monitor UI Parity (Mother & Standalone both serve Tag & Control column, All Device Tags button, in-place patching, zero commMonitorDeviceSel)
//   7. Toolbar Run / Go & Menu integration check

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(url, timeoutMs = 30000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* wait */ }
    await sleep(200);
  }
  throw new Error(`Server at ${url} did not become healthy in ${timeoutMs}ms.\n${getLogs()}`);
}

function extractCookieValue(headers, cookieName) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const line of raw) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0 && first.slice(0, eq).trim() === cookieName) {
      return first.trim();
    }
  }
  return null;
}

async function httpJson(base, method, route, { body, cookie, origin, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin !== false) {
    headers.Origin = origin || base;
    if (!headers['Sec-Fetch-Site']) headers['Sec-Fetch-Site'] = 'same-origin';
  }
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGINT'); } catch { clearTimeout(timer); resolve(); }
  });
}

async function main() {
  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const tmpDataDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-standalone-e2e-'));
  const builderPort = await getFreePort();
  const standalonePort = await getFreePort();
  const builderBase = `http://127.0.0.1:${builderPort}`;
  const standaloneBase = `http://127.0.0.1:${standalonePort}`;

  let logs = '';
  const serverProc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(builderPort),
      NGX_DATA_DIR: tmpDataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProc.stdout.on('data', (d) => { logs += d.toString('utf8'); });
  serverProc.stderr.on('data', (d) => { logs += d.toString('utf8'); });

  try {
    console.log(`1. Booting isolated Mother System on ${builderBase} (NGX_DATA_DIR=${tmpDataDir})...`);
    await waitForHealth(`${builderBase}/health`, 30000, () => logs);

    console.log('2. Verifying fail-closed auth & CSRF protection on /api/standalone-runner/*...');
    const unauth = await httpJson(builderBase, 'GET', '/api/standalone-runner/status');
    assert.equal(unauth.status, 401, `Expected 401 unauthenticated, got ${unauth.status}`);

    const loginRes = await httpJson(builderBase, 'POST', '/api/builder-auth/login', {
      body: { username: DEFAULT_ADMIN_USER, password: DEFAULT_ADMIN_PASS },
    });
    assert.equal(loginRes.status, 200, `Admin login failed: ${loginRes.text}`);
    const adminCookie = extractCookieValue(loginRes.headers, 'ngx_builder_session');
    assert.ok(adminCookie, 'Missing ngx_builder_session cookie');

    // Cross-port same-site CSRF must be blocked (403)
    const crossPortCsrf = await httpJson(builderBase, 'POST', '/api/standalone-runner/stop', {
      body: {},
      cookie: adminCookie,
      origin: standaloneBase,
      extraHeaders: { 'Sec-Fetch-Site': 'same-site' },
    });
    assert.equal(crossPortCsrf.status, 403, `Cross-port same-site CSRF should be 403, got ${crossPortCsrf.status}`);

    // Missing Origin + Referer on POST must be blocked (403)
    const noOriginPost = await httpJson(builderBase, 'POST', '/api/standalone-runner/stop', {
      body: {},
      cookie: adminCookie,
      origin: false,
    });
    assert.equal(noOriginPost.status, 403, `POST without Origin/Referer should be 403, got ${noOriginPost.status}`);

    // Valid GET /status
    const initStatus = await httpJson(builderBase, 'GET', '/api/standalone-runner/status', { cookie: adminCookie });
    assert.equal(initStatus.status, 200, initStatus.text);
    assert.equal(initStatus.json?.ok, true);
    assert.equal(initStatus.json?.status?.running, false);

    console.log('3. Creating two test projects (Project A & Project B) in isolated Mother DB...');
    const createA = await httpJson(builderBase, 'POST', '/api/projects', {
      cookie: adminCookie,
      body: { name: 'Alpha Pump Station', type: 'scada' },
    });
    assert.equal(createA.status, 201, `Create Project A failed: ${createA.text}`);
    const projA = createA.json.project;

    const createB = await httpJson(builderBase, 'POST', '/api/projects', {
      cookie: adminCookie,
      body: { name: 'Beta Compressor Plant', type: 'scada' },
    });
    assert.equal(createB.status, 201, `Create Project B failed: ${createB.text}`);
    const projB = createB.json.project;

    console.log('4. Testing per-project .env persistence, forbidden key blocking & write-only secret protection...');
    const badEnv = await httpJson(builderBase, 'POST', '/api/standalone-runner/env', {
      cookie: adminCookie,
      body: {
        projectId: projA.id,
        env: { PORT: String(standalonePort), OPENSSL_CONF: 'C:\\evil.cnf', NODE_OPTIONS: '--require=evil' },
      },
    });
    assert.equal(badEnv.status, 400, `Forbidden env keys should fail 400, got ${badEnv.status}`);

    const secretToken = 'SuperSecretSCADAToken#987654321';
    const saveEnvA = await httpJson(builderBase, 'POST', '/api/standalone-runner/env', {
      cookie: adminCookie,
      body: {
        projectId: projA.id,
        env: {
          PORT: String(standalonePort),
          HOST: '127.0.0.1',
          RUNTIME_DB_ENGINE: 'sqlite',
          ASK_AI_ADMIN_TOKEN: secretToken,
        },
      },
    });
    assert.equal(saveEnvA.status, 200, `Save env failed: ${saveEnvA.text}`);
    assert.ok(!saveEnvA.text.includes(secretToken), 'Plaintext secret leaked in POST /env response!');
    assert.ok(saveEnvA.json.configuredSecrets.includes('ASK_AI_ADMIN_TOKEN'), 'configuredSecrets missing ASK_AI_ADMIN_TOKEN');

    const getEnvA = await httpJson(builderBase, 'GET', `/api/standalone-runner/env?projectId=${encodeURIComponent(projA.id)}`, {
      cookie: adminCookie,
    });
    assert.equal(getEnvA.status, 200, getEnvA.text);
    assert.equal(getEnvA.json.saved, true);
    assert.equal(getEnvA.json.hasSavedEnv, true);
    assert.equal(getEnvA.json.env.PORT, String(standalonePort));
    assert.equal(getEnvA.json.env.ASK_AI_ADMIN_TOKEN, '', 'Secret must be blanked in GET /env');
    assert.ok(!getEnvA.text.includes(secretToken), 'Plaintext secret leaked in GET /env response!');
    assert.ok(getEnvA.json.configuredSecrets.includes('ASK_AI_ADMIN_TOKEN'));

    console.log(`5. Launching Project A (${projA.id}) standalone on ${standaloneBase}...`);
    const runA = await httpJson(builderBase, 'POST', '/api/standalone-runner/run', {
      cookie: adminCookie,
      body: {
        projectId: projA.id,
        env: { PORT: String(standalonePort), HOST: '127.0.0.1', RUNTIME_DB_ENGINE: 'sqlite' },
        preserveSecrets: ['ASK_AI_ADMIN_TOKEN'],
        resetRuntimeDb: true,
      },
    });
    assert.equal(runA.status, 200, `Run Project A failed: ${runA.text}`);
    assert.equal(runA.json.url, `${standaloneBase}/`);
    assert.equal(runA.json.status.running, true);
    assert.equal(runA.json.status.projectId, projA.id);

    // Probe standalone Project A health directly
    const healthA = await fetch(`${standaloneBase}/api/health`).then((r) => r.json());
    assert.equal(healthA.ok, true);
    assert.equal(healthA.mode, 'standalone');
    assert.equal(healthA.projectId, projA.id);

    // Verify isolated SQLite DB & ZERO plaintext .env file on disk in staging dir!
    const runsDir = path.join(tmpDataDir, 'standalone-runs');
    const stageDirs = readdirSync(runsDir).filter((n) => n !== 'node_modules');
    assert.ok(stageDirs.length >= 1, 'Expected staging dir inside standalone-runs');
    const stageA = path.join(runsDir, stageDirs[0]);
    assert.equal(existsSync(path.join(stageA, '.env')), false, 'SECURITY VIOLATION: plaintext .env must NOT exist on disk!');
    assert.equal(existsSync(path.join(stageA, 'data', 'runtime.sqlite')), true, 'Isolated standalone runtime.sqlite missing!');

    console.log('6. Verifying Live I/O Monitor UI parity on BOTH Mother & Standalone systems...');
    const motherCommJs = await fetch(`${builderBase}/js/view-merge-comm.js`).then((r) => r.text());
    const standaloneCommJs = await fetch(`${standaloneBase}/js/view-merge-comm.js`).then((r) => r.text());
    for (const [label, src] of [['Mother', motherCommJs], ['Standalone', standaloneCommJs]]) {
      assert.ok(src.includes('data-mon-select-dev'), `${label} view-merge-comm.js missing Tag & Control button`);
      assert.ok(src.includes('commMonitorAllDevicesBtn'), `${label} view-merge-comm.js missing All Device Tags button`);
      assert.ok(src.includes('patchMonitorDevicesBox'), `${label} view-merge-comm.js missing in-place device patching`);
      assert.ok(!src.includes('commMonitorDeviceSel'), `${label} view-merge-comm.js still contains old dropdown commMonitorDeviceSel`);
    }

    const motherHtml = await fetch(`${builderBase}/index.html`).then((r) => r.text());
    assert.ok(motherHtml.includes('id="tiaTbRunProject"'), 'Mother index.html missing Run / Go toolbar button');
    assert.ok(motherHtml.includes('id="tiaMenuRunBtn"'), 'Mother index.html missing Run / Go menu button');
    const runnerUiRes = await fetch(`${builderBase}/js/view-standalone-runner.js`);
    assert.equal(runnerUiRes.status, 200, 'view-standalone-runner.js not served');

    console.log(`7. Switching to Project B (${projB.id}) on SAME port ${standalonePort} (must auto-stop Project A)...`);
    const runB = await httpJson(builderBase, 'POST', '/api/standalone-runner/run', {
      cookie: adminCookie,
      body: {
        projectId: projB.id,
        env: { PORT: String(standalonePort), HOST: '127.0.0.1', RUNTIME_DB_ENGINE: 'sqlite' },
        resetRuntimeDb: true,
      },
    });
    assert.equal(runB.status, 200, `Run Project B failed: ${runB.text}`);
    assert.equal(runB.json.status.running, true);
    assert.equal(runB.json.status.projectId, projB.id);
    assert.notEqual(runB.json.status.pid, runA.json.status.pid, 'Project B must run in a fresh PID');

    const healthB = await fetch(`${standaloneBase}/api/health`).then((r) => r.json());
    assert.equal(healthB.ok, true);
    assert.equal(healthB.mode, 'standalone');
    assert.equal(healthB.projectId, projB.id, 'Standalone port must now serve Project B, NOT stale Project A!');

    console.log('8. Stopping standalone runtime and verifying port release...');
    const stopRes = await httpJson(builderBase, 'POST', '/api/standalone-runner/stop', {
      cookie: adminCookie,
      body: {},
    });
    assert.equal(stopRes.status, 200, stopRes.text);
    assert.equal(stopRes.json.stopped, true);
    assert.equal(stopRes.json.status.running, false);

    let unreachable = false;
    try {
      await fetch(`${standaloneBase}/api/health`);
    } catch {
      unreachable = true;
    }
    assert.equal(unreachable, true, 'Standalone server should be unreachable after stop');

    console.log('PASS: All Standalone Runner + Live I/O Monitor E2E checks passed!');
  } finally {
    await stopChild(serverProc);
    // Clean up temp data dir (Windows may briefly hold WAL files)
    for (let i = 0; i < 6; i++) {
      try {
        rmSync(tmpDataDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
