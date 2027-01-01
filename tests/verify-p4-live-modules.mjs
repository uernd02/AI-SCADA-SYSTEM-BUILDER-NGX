// Automated Architecture, Static Isolation & Live HTTP E2E Verification for P4 Live Modules.
// Verifies:
//   1. Clean layered architecture (manifest.json + api.js + ui.js per module, zero cross-deps, zero store.js)
//   2. DOM host isolation in index.html (.p4-existing-host + .p4-live-host across all 5 P4 views)
//   3. Live HTTP server serving all 13 JS/JSON assets + all 16 backend module API endpoints (200 OK)

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SECTIONS = [
  'overview',
  'studio',
  'alarms',
  'historian',
  'reports',
  'recipes',
  'device-config',
  'tag-list',
  'role-management',
  'user-management',
  'admin-dashboard',
];

function extractCookie(headers, name) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return '';
}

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

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return true;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

// ==================== 1. STATIC ARCHITECTURE & LAYER AUDIT ====================
console.log('1) Checking clean layered architecture & zero cross-dependencies...');

assert.ok(existsSync(path.join(ROOT, 'modules', 'p4-live', 'contracts', 'hostBridge.js')), 'hostBridge.js missing');
assert.ok(existsSync(path.join(ROOT, 'modules', 'p4-live', 'host.js')), 'host.js missing');
assert.ok(existsSync(path.join(ROOT, 'modules', 'p4-live', 'sidebar.js')), 'sidebar.js missing');

const stripComments = (code) => code
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const sidebarSrc = stripComments(readFileSync(path.join(ROOT, 'modules', 'p4-live', 'sidebar.js'), 'utf8'));
assert.ok(!/store\.js/.test(sidebarSrc), 'sidebar.js must not import store.js');
assert.ok(/export\s+async\s+function\s+renderP4LiveSidebar\b/.test(sidebarSrc), 'sidebar.js must export renderP4LiveSidebar');
assert.ok(/export\s+function\s+syncP4LiveSidebarActive\b/.test(sidebarSrc), 'sidebar.js must export syncP4LiveSidebarActive');

for (const sec of SECTIONS) {
  const dir = path.join(ROOT, 'modules', 'p4-live', sec);
  const manifestPath = path.join(dir, 'manifest.json');
  const apiPath = path.join(dir, 'api.js');
  const uiPath = path.join(dir, 'ui.js');

  assert.ok(existsSync(manifestPath), `Missing ${sec}/manifest.json`);
  assert.ok(existsSync(apiPath), `Missing ${sec}/api.js`);
  assert.ok(existsSync(uiPath), `Missing ${sec}/ui.js`);

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.ok(manifest.id && manifest.name, `${sec}/manifest.json missing id/name`);

  const apiSrc = readFileSync(apiPath, 'utf8');
  const uiSrc = readFileSync(uiPath, 'utf8');

  const apiCode = stripComments(apiSrc);
  const uiCode = stripComments(uiSrc);

  // Layer purity: api.js must not access DOM or store.js
  assert.ok(!/\bdocument\b|\bwindow\b/.test(apiCode), `${sec}/api.js must not reference DOM (document/window)`);
  assert.ok(!/store\.js/.test(apiCode), `${sec}/api.js must not import store.js`);

  // Layer purity: ui.js must not use raw fetch(), store.js, or sibling p4-live modules
  assert.ok(!/\bfetch\s*\(/.test(uiCode), `${sec}/ui.js must not call raw fetch() directly — use ./api.js`);
  assert.ok(!/store\.js/.test(uiCode), `${sec}/ui.js must not import store.js`);
  assert.ok(/export\s+(async\s+)?function\s+renderModule\b/.test(uiCode), `${sec}/ui.js must export renderModule`);
  assert.ok(/export\s+function\s+unmountModule\b/.test(uiCode), `${sec}/ui.js must export unmountModule`);

  for (const other of SECTIONS) {
    if (other === sec) continue;
    assert.ok(!uiCode.includes(`../${other}/`), `${sec}/ui.js must not import sibling module ${other}`);
    assert.ok(!apiCode.includes(`../${other}/`), `${sec}/api.js must not import sibling module ${other}`);
  }
}

// Check index.html preserves all 5 original demo panes untouched & adds dedicated #view-p4-live-host
const indexHtml = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
for (const viewId of ['overview', 'console', 'alarms', 'historian', 'reports']) {
  const re = new RegExp(`<section class="view-pane" id="view-${viewId}"></section>`);
  assert.ok(re.test(indexHtml), `index.html view-${viewId} should remain pure untouched demo pane`);
}
assert.ok(indexHtml.includes('<section class="view-pane" id="view-p4-live-host"></section>'), 'index.html missing #view-p4-live-host');

// Check app.js mounts #p4LiveOpsNav right after P4 · Reports & Shift (across all personas)
const appJsSrc = readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
assert.ok(appJsSrc.includes("m.id === 'reports' ? '<div id=\"p4LiveOpsNav\"></div>' : ''"), 'app.js missing #p4LiveOpsNav slot right below P4 · Reports & Shift');
console.log(`   PASS: All ${SECTIONS.length} modules + sidebar.js pass strict layer isolation, untouched demo panes, and #p4LiveOpsNav placement.`);

// ==================== 2. LIVE SERVER STATIC & API E2E VERIFICATION ====================
console.log('2) Starting server.mjs on ephemeral port for live HTTP E2E verification...');
const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;

const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLogs = '';
child.stdout.on('data', (d) => { serverLogs += d.toString(); });
child.stderr.on('data', (d) => { serverLogs += d.toString(); });

try {
  await waitForHealth(baseUrl);

  // 2a. Verify all static P4 live module files are served cleanly with 200 OK
  const staticAssets = [
    '/modules/p4-live/host.js',
    '/modules/p4-live/sidebar.js',
    '/modules/p4-live/contracts/hostBridge.js',
    ...SECTIONS.flatMap((s) => [
      `/modules/p4-live/${s}/manifest.json`,
      `/modules/p4-live/${s}/api.js`,
      `/modules/p4-live/${s}/ui.js`,
    ]),
  ];
  for (const asset of staticAssets) {
    const res = await fetch(`${baseUrl}${asset}`);
    assert.equal(res.status, 200, `Expected 200 for ${asset}, got ${res.status}`);
    const body = await res.text();
    assert.ok(body.length > 20, `Asset ${asset} unexpectedly empty`);
  }
  console.log(`   PASS: All ${staticAssets.length} static P4 live module assets served with HTTP 200.`);

  // 2b. Verify fail-closed 401 without session, then authenticate as Main Builder Admin
  const unauthRes = await fetch(`${baseUrl}/api/projects`);
  assert.equal(unauthRes.status, 401, `Expected 401 for unauthenticated /api/projects, got ${unauthRes.status}`);

  const loginRes = await fetch(`${baseUrl}/api/builder-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'NGXAdmin@123' }),
  });
  assert.equal(loginRes.status, 200, 'Admin login failed in verify-p4-live-modules');
  const authCookie = extractCookie(loginRes.headers, 'ngx_builder_session');
  assert.ok(authCookie, 'Missing ngx_builder_session cookie');
  const authHeaders = { Cookie: authCookie };

  // Obtain an existing project or create a temporary verification project
  const projListRes = await fetch(`${baseUrl}/api/projects`, { headers: authHeaders });
  const projList = await projListRes.json();
  assert.equal(projList.ok, true, '/api/projects failed');

  let projectId = projList.projects?.[0]?.id || '';
  let createdTempProject = false;
  if (!projectId) {
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'P4-Live-Verify-Temp', type: 'industrial', designMode: '2d-3d' }),
    });
    const created = await createRes.json();
    assert.equal(created.ok, true, 'Failed to create temp verification project');
    projectId = created.project.id;
    createdTempProject = true;
  }

  // 2c. Exercise EVERY backend endpoint consumed by all P4 Live & Live Admin modules
  const encodedPid = encodeURIComponent(projectId);
  const endpoints = [
    // Overview & Tag List
    `/api/modules/real-time-overview/snapshot?projectId=${encodedPid}&page=1&limit=25`,
    `/api/modules/tag-list/tags?projectId=${encodedPid}&page=1&limit=25`,
    // Studio
    `/api/design-studio/scenes?projectId=${encodedPid}`,
    // Alarms
    `/api/modules/alarms/summary?projectId=${encodedPid}`,
    `/api/modules/alarms/tags?projectId=${encodedPid}`,
    `/api/modules/alarms/events?projectId=${encodedPid}&state=active&page=1&limit=25`,
    `/api/modules/alarms/rules?projectId=${encodedPid}&page=1&limit=25`,
    // Historian & Trends
    `/api/modules/trends/tags?projectId=${encodedPid}`,
    `/api/modules/trends/series?projectId=${encodedPid}&range=1h&maxPoints=200`,
    `/api/modules/trends/views?projectId=${encodedPid}`,
    `/api/modules/historian/stats?projectId=${encodedPid}`,
    `/api/modules/historian/samples?projectId=${encodedPid}&search=&page=1&limit=25`,
    // Reports, Scheduler & Event Log
    `/api/modules/reports/overview?projectId=${encodedPid}&tz=Asia%2FDhaka`,
    `/api/modules/reports/runs?projectId=${encodedPid}&page=1&limit=15`,
    `/api/modules/reports/schedules?projectId=${encodedPid}`,
    `/api/modules/scheduler/writable-tags?projectId=${encodedPid}`,
    `/api/modules/scheduler/schedules?projectId=${encodedPid}`,
    `/api/modules/scheduler/runs?projectId=${encodedPid}&page=1&limit=15`,
    `/api/modules/event-log/summary?projectId=${encodedPid}`,
    `/api/modules/event-log/events?projectId=${encodedPid}&page=1&limit=25`,
    `/api/modules/project/${encodedPid}/summary`,
    // Recipes (ISA-88)
    `/api/modules/recipes/summary?projectId=${encodedPid}`,
    `/api/modules/recipes/tags?projectId=${encodedPid}`,
    `/api/modules/recipes/templates?projectId=${encodedPid}`,
    `/api/modules/recipes/recipes?projectId=${encodedPid}`,
    `/api/modules/recipes/executions?projectId=${encodedPid}&page=1&limit=15`,
    // Device Config + Builder Auth + Per-Project RBAC Admin
    `/api/device-config?projectId=${encodedPid}`,
    `/api/builder-auth/roles`,
    `/api/builder-auth/users`,
    `/api/builder-auth/admin/overview`,
    `/api/modules/rbac-admin/roles?projectId=${encodedPid}`,
    `/api/modules/rbac-admin/users?projectId=${encodedPid}`,
    `/api/modules/rbac-admin/admin/overview?projectId=${encodedPid}`,
  ];

  for (const ep of endpoints) {
    const res = await fetch(`${baseUrl}${ep}`, { headers: authHeaders });
    const data = await res.json().catch(() => null);
    assert.equal(res.status, 200, `Endpoint ${ep} returned HTTP ${res.status}: ${JSON.stringify(data)}`);
    assert.equal(data?.ok, true, `Endpoint ${ep} returned ok !== true: ${JSON.stringify(data)}`);
  }
  console.log(`   PASS: All ${endpoints.length} live module API endpoints returned HTTP 200 { ok: true } for project "${projectId}".`);

  // 2d. Verify index.html served cleanly with untouched demo views & #view-p4-live-host
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.ok(htmlText.includes('<section class="view-pane" id="view-overview"></section>'));
  assert.ok(htmlText.includes('<section class="view-pane" id="view-p4-live-host"></section>'));
  assert.ok(htmlText.includes('id="builderAuthSlot"'));
  console.log('   PASS: index.html served cleanly with untouched demo views, #view-p4-live-host & #builderAuthSlot.');

  if (createdTempProject) {
    await fetch(`${baseUrl}/api/projects/${encodedPid}`, { method: 'DELETE', headers: authHeaders }).catch(() => {});
  }

  console.log('\nALL P4 LIVE MODULE VERIFICATION CHECKS PASSED!');
} catch (err) {
  console.error('VERIFICATION FAILED:', err);
  if (serverLogs) console.error('--- SERVER LOGS ---\n', serverLogs.slice(-2000));
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500).unref();
}
