// Comprehensive E2E Verification for Historian + Trends (Single & Multi Sub-Sections)
// across Pure Domain, Standalone Runnable ZIP, and Run/Go (standalone-runner).
// Uses ephemeral TCP ports (NEVER touches port 4800 or builder port 4700).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildTrendSeriesCsv,
  computeSeriesStats,
  escapeTrendCsvCell,
  isDiscreteTag,
  normalizeAlarmRuleBands,
  normalizeTrendMode,
  normalizeViewConfig,
} from '../modules/trends/domain.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer } from '../modules/_core/zipBuilder.mjs';
import { createStandaloneRunnerService } from '../modules/standalone-runner/service.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const data = await res.json();
        if (data?.ok) return data;
      }
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for runtime health at ${baseUrl}`);
}

async function loginStandaloneAdmin(baseUrl, projectId) {
  // Check session state / setup-required status first
  const sessRes = await fetch(`${baseUrl}/api/modules/rbac-admin/auth/session?projectId=${encodeURIComponent(projectId)}`);
  const sessData = await sessRes.json();
  if (sessData?.authenticated && sessRes.headers.get('set-cookie')) {
    return sessRes.headers.get('set-cookie').split(';')[0];
  }

  // Bootstrap initial admin if required, otherwise login with default admin credentials
  if (sessData?.setupRequired) {
    const setupRes = await fetch(`${baseUrl}/api/modules/rbac-admin/auth/bootstrap-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        username: 'admin',
        password: 'AdminTestPassword!123',
        displayName: 'Test Admin',
      }),
    });
    const setupBody = await setupRes.json().catch(() => ({}));
    if (setupRes.ok && setupBody?.ok) {
      const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] || '';
      if (cookie) return cookie;
    }
  }

  for (const pwd of ['NGXAdmin@123', 'AdminTestPassword!123', 'admin123', 'admin']) {
    const res = await fetch(`${baseUrl}/api/modules/rbac-admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, username: 'admin', password: pwd }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.ok) {
      const cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
      if (cookie) return cookie;
      if (body?.sessionToken) return `ngx_rt_session=${body.sessionToken}`;
    }
  }
  throw new Error('Could not authenticate standalone runtime admin session.');
}

async function verifyStandaloneRuntimeEndpoints(baseUrl, projectId, label) {
  const health = await waitForHealth(baseUrl);
  assert.equal(health.ok, true, `[${label}] health ok`);
  assert.equal(health.projectId, projectId, `[${label}] health projectId match`);
  assert.ok(health.loadedModules.includes('historian'), `[${label}] historian module loaded`);
  assert.ok(health.loadedModules.includes('trends'), `[${label}] trends module loaded`);

  // 1. Fail-closed unauthenticated check
  const unauthHist = await fetch(`${baseUrl}/api/modules/historian/stats?projectId=${encodeURIComponent(projectId)}`);
  assert.equal(unauthHist.status, 401, `[${label}] unauth historian stats rejected 401`);
  const unauthTrends = await fetch(`${baseUrl}/api/modules/trends/tags?projectId=${encodeURIComponent(projectId)}`);
  assert.equal(unauthTrends.status, 401, `[${label}] unauth trends tags rejected 401`);

  // 2. Verify static UI modules served cleanly & server .mjs files blocked
  for (const uiPath of [
    '/modules/historian/ui.js',
    '/modules/trends/ui.js',
    '/modules/trends/chartEngine.js',
    '/modules/trends/singleView.js',
    '/modules/trends/multiView.js',
    '/js/runtime-app.js',
  ]) {
    const r = await fetch(`${baseUrl}${uiPath}`);
    assert.equal(r.status, 200, `[${label}] static UI asset ${uiPath} returns 200`);
  }
  const blockedMjs = await fetch(`${baseUrl}/modules/trends/service.mjs`);
  assert.ok(blockedMjs.status === 403 || blockedMjs.status === 404, `[${label}] .mjs source file blocked (got ${blockedMjs.status})`);

  // Verify runtime-app.js contains both Trends sub-sections in Project Tree
  const rtAppJs = await (await fetch(`${baseUrl}/js/runtime-app.js`)).text();
  assert.ok(rtAppJs.includes('trends:single'), `[${label}] runtime-app.js defines trends:single`);
  assert.ok(rtAppJs.includes('trends:multi'), `[${label}] runtime-app.js defines trends:multi`);
  assert.ok(rtAppJs.includes('Single Device & Parameter'), `[${label}] tree includes Single Device & Parameter`);
  assert.ok(rtAppJs.includes('Multi Device & Parameter'), `[${label}] tree includes Multi Device & Parameter`);

  // 3. Authenticate admin session
  const cookie = await loginStandaloneAdmin(baseUrl, projectId);
  const authHeaders = { Cookie: cookie };

  // 4. Security: Project scope mismatch rejected 403
  const mismatchHist = await fetch(`${baseUrl}/api/modules/historian/stats?projectId=other-evil-project`, { headers: authHeaders });
  assert.equal(mismatchHist.status, 403, `[${label}] historian rejects mismatched projectId (403)`);
  const mismatchTrends = await fetch(`${baseUrl}/api/modules/trends/tags?projectId=other-evil-project`, { headers: authHeaders });
  assert.equal(mismatchTrends.status, 403, `[${label}] trends rejects mismatched projectId (403)`);

  // 5. Historian endpoints (exact failing route from Image 2 + full suite)
  const hStatsRes = await fetch(`${baseUrl}/api/modules/historian/stats?projectId=${encodeURIComponent(projectId)}`, { headers: authHeaders });
  const hStats = await hStatsRes.json();
  assert.equal(hStatsRes.status, 200, `[${label}] historian /stats 200: ${JSON.stringify(hStats)}`);
  assert.equal(hStats.ok, true, `[${label}] historian /stats ok`);

  const hTagsRes = await fetch(`${baseUrl}/api/modules/historian/tags?projectId=${encodeURIComponent(projectId)}`, { headers: authHeaders });
  const hTags = await hTagsRes.json();
  assert.equal(hTagsRes.status, 200, `[${label}] historian /tags 200`);
  assert.ok(hTags.tags.length >= 2, `[${label}] historian /tags discovers configured project tags`);

  const hCfgPut = await fetch(`${baseUrl}/api/modules/historian/config`, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, enabled: true, mode: 'ALL', intervalMs: 1000, covDeadband: 0, retentionDays: 60 }),
  });
  const hCfgBody = await hCfgPut.json();
  assert.equal(hCfgPut.status, 200, `[${label}] historian PUT /config 200`);
  assert.equal(hCfgBody.config.retentionDays, 60, `[${label}] historian config persisted`);

  const hSamplesRes = await fetch(`${baseUrl}/api/modules/historian/samples?projectId=${encodeURIComponent(projectId)}&page=1&limit=50`, { headers: authHeaders });
  assert.equal(hSamplesRes.status, 200, `[${label}] historian /samples 200`);

  const hCsvRes = await fetch(`${baseUrl}/api/modules/historian/export.csv?projectId=${encodeURIComponent(projectId)}`, { headers: authHeaders });
  assert.equal(hCsvRes.status, 200, `[${label}] historian /export.csv 200`);
  assert.ok((await hCsvRes.text()).includes('timestamp_iso'), `[${label}] historian CSV has header`);

  // 6. Trends endpoints (exact failing route from Image 1 + Single & Multi sub-sections)
  const tTagsRes = await fetch(`${baseUrl}/api/modules/trends/tags?projectId=${encodeURIComponent(projectId)}`, { headers: authHeaders });
  const tTags = await tTagsRes.json();
  assert.equal(tTagsRes.status, 200, `[${label}] trends /tags 200: ${JSON.stringify(tTags)}`);
  assert.equal(tTags.ok, true, `[${label}] trends /tags ok`);
  assert.ok(tTags.devices.length >= 2, `[${label}] trends /tags returns grouped devices`);
  assert.ok(tTags.tags.some((t) => t.discrete === true), `[${label}] trends /tags identifies discrete/boolean tags`);

  // Single Device & Parameter query
  const singleRes = await fetch(
    `${baseUrl}/api/modules/trends/series?projectId=${encodeURIComponent(projectId)}&mode=single&deviceId=plc-1&tags=Pump1_Pressure&range=1h`,
    { headers: authHeaders }
  );
  const singleData = await singleRes.json();
  assert.equal(singleRes.status, 200, `[${label}] trends /series?mode=single 200`);
  assert.equal(singleData.mode, 'single', `[${label}] single mode echoed`);
  assert.equal(singleData.series.length, 1, `[${label}] single mode returns 1 series`);
  assert.equal(singleData.series[0].tag, 'Pump1_Pressure');
  assert.ok(Array.isArray(singleData.series[0].alarmBands), `[${label}] single series exposes alarmBands array`);

  // Multi Device & Multi Parameter query
  const multiRes = await fetch(
    `${baseUrl}/api/modules/trends/series?projectId=${encodeURIComponent(projectId)}&mode=multi&tags=Pump1_Pressure,VFD2_Freq,Pump1_Run&range=1h`,
    { headers: authHeaders }
  );
  const multiData = await multiRes.json();
  assert.equal(multiRes.status, 200, `[${label}] trends /series?mode=multi 200`);
  assert.equal(multiData.mode, 'multi', `[${label}] multi mode echoed`);
  assert.equal(multiData.series.length, 3, `[${label}] multi mode returns all 3 cross-device tags`);

  // Save & list mode-aware views (Single + Multi)
  const saveSingleRes = await fetch(`${baseUrl}/api/modules/trends/views`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId,
      name: 'Pump 1 Pressure Watch',
      mode: 'single',
      tags: ['Pump1_Pressure'],
      rangeKey: '15m',
      config: { deviceId: 'plc-1', yMin: 0, yMax: 10, showAlarmBands: true },
    }),
  });
  const saveSingle = await saveSingleRes.json();
  assert.equal(saveSingleRes.status, 201, `[${label}] save single trend view 201`);
  assert.equal(saveSingle.view.mode, 'single');
  assert.equal(saveSingle.view.config.yMax, 10);

  const saveMultiRes = await fetch(`${baseUrl}/api/modules/trends/views`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId,
      name: 'Plant Cross-Device Correlation',
      mode: 'multi',
      tags: ['Pump1_Pressure', 'VFD2_Freq'],
      rangeKey: '1h',
      config: { layout: 'stacked' },
    }),
  });
  const saveMulti = await saveMultiRes.json();
  assert.equal(saveMultiRes.status, 201, `[${label}] save multi trend view 201`);
  assert.equal(saveMulti.view.mode, 'multi');
  assert.equal(saveMulti.view.config.layout, 'stacked');

  const singleViews = await (await fetch(`${baseUrl}/api/modules/trends/views?projectId=${encodeURIComponent(projectId)}&mode=single`, { headers: authHeaders })).json();
  assert.equal(singleViews.views.length, 1, `[${label}] mode=single view filter works`);
  const multiViews = await (await fetch(`${baseUrl}/api/modules/trends/views?projectId=${encodeURIComponent(projectId)}&mode=multi`, { headers: authHeaders })).json();
  assert.equal(multiViews.views.length, 1, `[${label}] mode=multi view filter works`);

  // Trends CSV export
  const tCsvRes = await fetch(`${baseUrl}/api/modules/trends/export.csv?projectId=${encodeURIComponent(projectId)}&mode=multi&tags=Pump1_Pressure,VFD2_Freq&range=1h`, { headers: authHeaders });
  assert.equal(tCsvRes.status, 200, `[${label}] trends /export.csv 200`);
  assert.ok((await tCsvRes.text()).includes('device_name'), `[${label}] trends CSV includes header`);

  // Cleanup saved views
  const del1 = await fetch(`${baseUrl}/api/modules/trends/views/${encodeURIComponent(saveSingle.view.id)}?projectId=${encodeURIComponent(projectId)}`, { method: 'DELETE', headers: authHeaders });
  assert.equal(del1.status, 200, `[${label}] delete single view 200`);
  const del2 = await fetch(`${baseUrl}/api/modules/trends/views/${encodeURIComponent(saveMulti.view.id)}?projectId=${encodeURIComponent(projectId)}`, { method: 'DELETE', headers: authHeaders });
  assert.equal(del2.status, 200, `[${label}] delete multi view 200`);
}

async function run() {
  console.log('=== 1. Pure Domain & Security Unit Checks ===');
  assert.equal(isDiscreteTag({ dataType: 'bool' }), true);
  assert.equal(isDiscreteTag({ dataType: 'float32' }), false);
  assert.equal(normalizeTrendMode('single', 3), 'single');
  assert.equal(normalizeTrendMode('invalid', 1), 'single');
  assert.equal(normalizeTrendMode('invalid', 4), 'multi');
  assert.equal(normalizeViewConfig({ layout: 'stacked', yMin: 10, yMax: 5 }, 'single').yMin, null, 'invalid yMin>=yMax rejected');

  const stats = computeSeriesStats([
    { tsMs: 1000, value: 10, quality: 'GOOD' },
    { tsMs: 2000, value: null, quality: 'DISCONNECTED' },
    { tsMs: 3000, value: 20, quality: 'GOOD' },
  ]);
  assert.equal(stats.delta, 10);
  assert.equal(stats.gapCount, 1);
  assert.equal(stats.goodPct, 66.7);
  assert.equal(stats.stdDev, 5);

  const bands = normalizeAlarmRuleBands({
    id: 'r1',
    name: 'High Pressure',
    tagName: 'Pump1_Pressure',
    operator: '>=',
    threshold_json: '8.5',
    severity: 'critical',
  });
  assert.equal(bands.length, 1);
  assert.equal(bands[0].direction, 'high');
  assert.equal(bands[0].value, 8.5);

  // Formula-injection neutralization
  assert.equal(escapeTrendCsvCell('=CMD|calc'), `"'=CMD|calc"`);
  assert.equal(escapeTrendCsvCell(-12.5), '"-12.5"');
  const csvOut = buildTrendSeriesCsv([{
    tag: '=EVIL',
    deviceName: 'PLC-1',
    deviceId: 'plc-1',
    unit: 'Bar',
    points: [{ tsMs: 1700000000000, value: 4.2, quality: 'GOOD', source: 'live' }],
  }]);
  assert.ok(csvOut.includes(`"'=EVIL"`), 'CSV neutralizes formula injection in tag name');

  // Verify apiBase resolution fix in BOTH historian/ui.js and trends/ui.js
  const histUiSrc = readFileSync(path.join(ROOT_DIR, 'modules/historian/ui.js'), 'utf8');
  const trdUiSrc = readFileSync(path.join(ROOT_DIR, 'modules/trends/ui.js'), 'utf8');
  assert.ok(histUiSrc.includes('resolveModuleBaseUrl'), 'historian/ui.js uses resolveModuleBaseUrl');
  assert.ok(trdUiSrc.includes('resolveModuleBaseUrl'), 'trends/ui.js uses resolveModuleBaseUrl');
  assert.ok(!histUiSrc.includes('`${apiBase}/api/modules/historian`'), 'historian/ui.js no longer double-prefixes apiBase');
  assert.ok(!trdUiSrc.includes('`${apiBase}/api/modules/trends`'), 'trends/ui.js no longer double-prefixes apiBase');

  // Verify zero cross-module JS imports in historian and trends
  for (const modFile of [
    'modules/historian/domain.mjs',
    'modules/historian/repository.mjs',
    'modules/historian/service.mjs',
    'modules/historian/http.mjs',
    'modules/trends/domain.mjs',
    'modules/trends/repository.mjs',
    'modules/trends/service.mjs',
    'modules/trends/http.mjs',
  ]) {
    const src = readFileSync(path.join(ROOT_DIR, modFile), 'utf8');
    assert.ok(!/from\s+['"]\.\.\/(?!_core\/)/.test(src), `${modFile} has zero cross-module JS imports`);
  }
  console.log('  [PASS] Domain, formula-safe CSV, apiBase normalization, and strict module isolation verified.');

  const tmpRoot = path.join(ROOT_DIR, 'data', `.tmp-hist-trends-e2e-${Date.now()}`);
  mkdirSync(tmpRoot, { recursive: true });

  const projectId = 'proj-hist-trends-e2e';
  const projectMeta = { id: projectId, name: 'Test Plant RT' };
  const commConfig = {
    devices: [
      { id: 'plc-1', name: 'PLC-1 Pump Station', protocol: 'modbus-tcp', host: '127.0.0.1', port: 5020 },
      { id: 'vfd-2', name: 'VFD-2 Main Drive', protocol: 'modbus-tcp', host: '127.0.0.1', port: 5021 },
    ],
    mappings: [
      { deviceId: 'plc-1', tag: 'Pump1_Pressure', type: 'float32', unit: 'Bar', access: 'read', area: 'holding', address: 0 },
      { deviceId: 'plc-1', tag: 'Pump1_Run', type: 'bool', unit: '', access: 'read', area: 'coil', address: 0 },
      { deviceId: 'vfd-2', tag: 'VFD2_Freq', type: 'float32', unit: 'Hz', access: 'read', area: 'holding', address: 10 },
    ],
  };
  const featureConfig = {
    preset: 'standard',
    modules: {
      'real-time-overview': true,
      alarms: true,
      historian: true,
      trends: true,
    },
  };

  let zipChild = null;
  let runnerService = null;

  try {
    console.log('=== 2. Standalone Runnable ZIP E2E Verification ===');
    const exported = await buildRunnableProjectZip({
      projectRoot: ROOT_DIR,
      project: projectMeta,
      commConfig,
      featureConfig,
      includeCatalog: false,
      designScene: false,
    });

    const zipExtractDir = path.join(tmpRoot, 'unzipped-rt');
    extractZipBuffer(exported.zipBuffer, zipExtractDir);

    assert.ok(existsSync(path.join(zipExtractDir, 'modules/trends/chartEngine.js')), 'ZIP includes trends/chartEngine.js');
    assert.ok(existsSync(path.join(zipExtractDir, 'modules/trends/singleView.js')), 'ZIP includes trends/singleView.js');
    assert.ok(existsSync(path.join(zipExtractDir, 'modules/trends/multiView.js')), 'ZIP includes trends/multiView.js');
    assert.ok(existsSync(path.join(zipExtractDir, 'modules/trends/ui.js')), 'ZIP includes trends/ui.js');
    assert.ok(existsSync(path.join(zipExtractDir, 'modules/historian/ui.js')), 'ZIP includes historian/ui.js');

    const zipPort = await getFreePort();
    zipChild = spawn(process.execPath, [path.join(zipExtractDir, 'server', 'runtime-server.mjs')], {
      cwd: zipExtractDir,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(zipPort),
        NGX_DATA_DIR: path.join(zipExtractDir, 'data'),
        DATA_DIR: path.join(zipExtractDir, 'data'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let zipErrLog = '';
    zipChild.stderr.on('data', (d) => { zipErrLog += String(d); });

    try {
      await verifyStandaloneRuntimeEndpoints(`http://127.0.0.1:${zipPort}`, projectId, 'ZIP-RT');
      console.log(`  [PASS] Standalone Runnable ZIP verified on port ${zipPort}.`);
    } catch (e) {
      console.error('ZIP runtime stderr:', zipErrLog);
      throw e;
    } finally {
      zipChild.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 400));
      zipChild = null;
    }

    console.log('=== 3. Run / Go (standalone-runner) E2E Verification ===');
    const runnerDataDir = path.join(tmpRoot, 'runner-data');
    mkdirSync(runnerDataDir, { recursive: true });
    const runGoPort = await getFreePort();

    runnerService = createStandaloneRunnerService({
      dataDir: runnerDataDir,
      rootDir: ROOT_DIR,
      builderPort: 4700,
      getProjectMeta: (pid) => (pid === projectId ? projectMeta : null),
      exportRunnableZip: async ({ skipArchive } = {}) => buildRunnableProjectZip({
        projectRoot: ROOT_DIR,
        project: projectMeta,
        commConfig,
        featureConfig,
        includeCatalog: false,
        designScene: false,
        skipArchive,
      }),
    });

    const started = await runnerService.saveAndRun({
      projectId,
      env: {
        PORT: String(runGoPort),
        HOST: '127.0.0.1',
        RUNTIME_DB_ENGINE: 'sqlite',
      },
      actor: 'admin',
    });
    assert.equal(started.ok, true, 'Run/Go saveAndRun returned ok');
    assert.equal(started.status.running, true, 'Run/Go status is running');

    await verifyStandaloneRuntimeEndpoints(`http://127.0.0.1:${runGoPort}`, projectId, 'RUN-GO');
    console.log(`  [PASS] Run / Go Standalone Runner verified on port ${runGoPort}.`);

    await runnerService.stop({ actor: 'admin' });
    await runnerService.close();
    runnerService = null;

    console.log('\nALL HISTORIAN + TRENDS (SINGLE & MULTI) + ZIP + RUN/GO E2E CHECKS PASSED!');
  } finally {
    if (zipChild) {
      try { zipChild.kill('SIGKILL'); } catch {}
    }
    if (runnerService) {
      try { await runnerService.stop({ actor: 'admin' }); } catch {}
      try { await runnerService.close(); } catch {}
    }
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Ignore Windows file lock cleanup race
    }
  }
}

run().catch((err) => {
  console.error('E2E VERIFICATION FAILED:', err);
  process.exit(1);
});
