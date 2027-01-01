// Phase 2 Comprehensive Verification Suite for Enterprise Ask AI (`modules/ask-ai/`):
// Covers ALL security, architecture, functional, and regression proofs (C1-C4, H1-H7, M1-M7, L1-L4):
// 1. Static Layer-Purity & Zero-Write-Dependency Assertions (Hexagonal Clean Architecture).
// 2. Pure Domain & Policy Unit Tests (errors, contracts, OPC-UA quality, bounded ranges, M1 write/false-positive/compound clauses, H3 replay redaction).
// 3. Hardened ModelHttpAdapter Unit Tests (OpenAI + Gemini JSON, listModels, H2 streaming byte-cap, L2 modelId validation, M7(3) local max_tokens, SSRF lock, timeouts).
// 4. SQLite Fallback Adapter E2E (C4 real ngx_mod_historian_samples & ngx_mod_alarm_events, groupBy/orderBy, C1 admin-session exchange, C2 tenant 403 & multi-project key preservation, H3/H4/H7, cleanup).
// 5. Live PostgreSQL 16 + createPgRunnableRuntime + 109-Tag / 12-Device / ISA-95 Plant E2E HTTP Integration Tests:
//    - C1: Unauthenticated LAN 401 rejected, raw bootstrap PIN rejected on normal routes, /admin-session exchange succeeds
//    - C2: Cross-project projectId override 403 PROJECT_FORBIDDEN (standalone + mod_auth)
//    - M7(1): CSRF Sec-Fetch-Site: cross-site, Origin mismatch, Referer mismatch (403), missing application/json (415)
//    - M6(1)(2): Client testOk stripping, test connection, staleRaceSkipped conflict handling, secret-preserving model update + provider guard
//    - C3 + H5 + H6: Zero-cap 109-tag plant-wide & ISA-95 asset queries, BAD & STALE excluded from live aggregates, live_bus BAD overlay + statusCode sync, hist_quality_gaps (`COMM_LOST`)
//    - Zero-notes RAG (EM01_KW_TOTAL, VFD03_M5, Bengali NFC, literal m³ & CO₂)
//    - H3 + H4: Entitlement revocation of 50 tags -> groupBy:'project', latest, quality_audit (historyBadSummary) replay redaction + mod_auth RBAC historian/alarms denial & replay redaction + null-owner conversation isolation
//    - H1: Remote-IP keyed concurrency semaphore (429 BUSY) & rate limiter (429 RATE_LIMITED) immune to x-ask-ai-session spoofing
//    - H7 + M6(3): Handover cleanup atomic lock, telemetry preserves settings, factory clears settings/notes/conversations/ngx-ai.key AND invalidates pre-handover admin sessions
//    - L1 + L3: AuditPort & PG event_log immutable audit trail preserves promptTokens/completionTokens, audits denied/failed chat, ZERO secret leakage!
//
// Usage:
//   node tests/verify-ask-ai-module.mjs            # Runs all 5 suites (including Live PG16)
//   node tests/verify-ask-ai-module.mjs --skip-pg  # Runs suites 1–4 offline without PG16

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  buildCoverageMetadata,
  classifyOpcUaQuality,
  formatMultiTurnEntityMemory,
  validateIntentPlan,
  validateProviderSettingsInput,
} from '../modules/ask-ai/domain/contracts.mjs';
import {
  AskAiError,
  assertBoundedRange,
  assertUuid,
  publicError,
  redactSecrets,
  text,
} from '../modules/ask-ai/domain/errors.mjs';
import {
  detectWriteOrControlRequest,
  intersectAllowedTagIds,
  redactRevokedMessages,
} from '../modules/ask-ai/domain/policy.mjs';
import {
  createModelHttpAdapter,
  resolveValidatedLocalEndpoint,
} from '../modules/ask-ai/adapters/modelHttpAdapter.mjs';
import { createModule as createAskAiModule } from '../modules/ask-ai/service.mjs';
import { createRuntimeDb } from '../modules/_core/runtimeDb.mjs';
import { ensureVendorKeypair } from '../modules/_core/entitlementCrypto.mjs';
import { createEntitlementStore } from '../modules/_core/entitlementStore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ASK_AI_DIR = path.join(PROJECT_ROOT, 'modules', 'ask-ai');
const SKIP_PG = process.argv.includes('--skip-pg');

// -----------------------------------------------------------------------------
// In-Memory HTTP Invocation Helper (exercises real transport/http.mjs end-to-end)
// -----------------------------------------------------------------------------

async function invokeAskAiHttp(
  mod,
  {
    method = 'GET',
    route = '/status',
    headers = {},
    body = undefined,
    authUser = undefined,
    remoteAddress = '127.0.0.1',
    ctx = {},
    omitJsonContentType = false,
  } = {},
) {
  const fullPath = `/api/modules/ask-ai${route.startsWith('/') ? route : `/${route}`}`;
  const url = new URL(fullPath, 'http://localhost:3000');
  const rawBody =
    body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);

  const normalizedHeaders = {
    host: 'localhost:3000',
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
  };
  if (method === 'POST' && !omitJsonContentType && normalizedHeaders['content-type'] === undefined) {
    normalizedHeaders['content-type'] = 'application/json';
  }
  if (rawBody !== null && normalizedHeaders['content-length'] === undefined) {
    normalizedHeaders['content-length'] = String(Buffer.byteLength(rawBody, 'utf8'));
  }

  const req = Readable.from(rawBody !== null ? [Buffer.from(rawBody, 'utf8')] : []);
  req.method = method;
  req.url = fullPath;
  req.headers = normalizedHeaders;
  req.socket = { remoteAddress };
  if (authUser !== undefined) req.authUser = authUser;

  const resEmitter = new EventEmitter();
  const resHeaders = {};
  const chunks = [];
  const res = Object.assign(resEmitter, {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) {
      resHeaders[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return resHeaders[String(k).toLowerCase()];
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      res.writableEnded = true;
      res.emit('finish');
    },
  });

  await mod.handleHttp(req, res, url.pathname.slice('/api/modules/ask-ai'.length) || '/', url, ctx);
  const rawText = Buffer.concat(chunks).toString('utf8');
  let json = null;
  try {
    json = rawText ? JSON.parse(rawText) : null;
  } catch {
    json = null;
  }
  return { status: res.statusCode, headers: resHeaders, text: rawText, json };
}

async function unlockAdminSession(mod, bootstrapToken, remoteAddress = '127.0.0.1') {
  const res = await invokeAskAiHttp(mod, {
    method: 'POST',
    route: '/admin-session',
    remoteAddress,
    body: { token: bootstrapToken },
  });
  assert.equal(res.status, 200, `Expected 200 from /admin-session, got ${res.status}: ${res.text}`);
  assert.ok(res.json?.token?.startsWith('askai_adm_'));
  return res.json.token;
}

// -----------------------------------------------------------------------------
// 1. Static Layer-Purity & Zero-Write-Dependency Verification
// -----------------------------------------------------------------------------

function collectMjsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMjsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      results.push(full);
    }
  }
  return results;
}

function extractImports(sourceCode) {
  const specs = [];
  const re = /(?:import\s+[\s\S]*?\s+from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
  let match;
  while ((match = re.exec(sourceCode)) !== null) {
    specs.push(match[1]);
  }
  return specs;
}

function verifyStaticLayerPurity() {
  const files = collectMjsFiles(ASK_AI_DIR);
  assert.ok(files.length >= 16, `Expected at least 16 .mjs files in modules/ask-ai, found ${files.length}`);

  const FORBIDDEN_GLOBAL_PATTERNS = [
    /server\/communication/i,
    /modules\/alarms/i,
    /modules\/historian/i,
    /modules\/recipes/i,
    /modules\/scheduler/i,
    /modules\/tag-list/i,
  ];

  for (const filePath of files) {
    const rel = path.relative(ASK_AI_DIR, filePath).replace(/\\/g, '/');
    const src = readFileSync(filePath, 'utf8');
    const imports = extractImports(src);

    for (const spec of imports) {
      for (const forbidden of FORBIDDEN_GLOBAL_PATTERNS) {
        assert.ok(
          !forbidden.test(spec),
          `Cross-module/write dependency violation in ${rel}: imports "${spec}"`,
        );
      }
    }

    if (rel.startsWith('domain/')) {
      for (const spec of imports) {
        assert.ok(
          !spec.startsWith('node:') && spec !== 'pg' && spec.startsWith('./'),
          `Domain layer purity violation in ${rel}: forbidden import "${spec}"`,
        );
      }
    } else if (rel.startsWith('ports/')) {
      for (const spec of imports) {
        assert.ok(
          !spec.startsWith('node:') &&
            spec !== 'pg' &&
            (spec.startsWith('./') || spec.startsWith('../domain/')),
          `Ports layer purity violation in ${rel}: forbidden import "${spec}"`,
        );
      }
    } else if (rel.startsWith('application/')) {
      for (const spec of imports) {
        assert.ok(
          !spec.startsWith('node:') &&
            spec !== 'pg' &&
            (spec.startsWith('../domain/') || spec.startsWith('../ports/') || spec.startsWith('./')),
          `Application layer purity violation in ${rel}: forbidden import "${spec}"`,
        );
      }
    }
  }

  console.log(`1. Static layer-purity & zero-write dependency check (${files.length} files): PASS`);
}

// -----------------------------------------------------------------------------
// 2. Pure Domain & Policy Unit Tests
// -----------------------------------------------------------------------------

function verifyDomainAndPolicy() {
  const pubErr = publicError(new AskAiError('TEST_ERR', 'Key sk-secret1234567890 failed', 400));
  assert.equal(pubErr.status, 400);
  assert.ok(!pubErr.message.includes('sk-secret1234567890'), 'publicError must redact API keys');
  assert.equal(publicError({ code: '25006' }).status, 403);
  assert.equal(publicError({ code: '42501' }).status, 503);
  assert.equal(publicError({ code: '08006' }).status, 503);
  assert.ok(!redactSecrets('Authorization: Bearer secret-tok-999').includes('secret-tok-999'));

  assert.equal(text('  hello  ', 20, 'Label'), 'hello');
  assert.throws(() => text('', 20, 'Label'), /required/i);
  assert.throws(() => assertUuid('not-a-uuid', 'id'), /valid UUID/i);

  const now = 1_760_000_000_000;
  const defRange = assertBoundedRange(null, null, { nowMs: now });
  assert.equal(defRange.defaulted, true);
  assert.equal(defRange.toMs - defRange.fromMs, 24 * 60 * 60 * 1000);
  assert.throws(() => assertBoundedRange(now - 400 * 86400_000, now, { nowMs: now }), /366 days/i);
  assert.throws(() => assertBoundedRange(now, now - 1000, { nowMs: now }), /fromMs < toMs/i);

  const cleanSettings = validateProviderSettingsInput({
    provider: 'gemini',
    model: 'models/gemini-2.5-flash',
    apiKey: 'AIza-demo-key-12345',
    testOk: true,
    revision: 99,
    testMessage: 'fake ok',
  });
  assert.deepEqual(cleanSettings, {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    apiKey: 'AIza-demo-key-12345',
  });
  assert.equal('testOk' in cleanSettings, false);

  const histPlan = validateIntentPlan(
    { operation: 'history', scopeKind: 'project', groupBy: 'asset', orderBy: 'sum_of_tag_avg_desc' },
    { nowMs: now },
  );
  assert.equal(histPlan.timeRangeDefaulted, true);
  assert.equal(histPlan.toMs - histPlan.fromMs, 24 * 60 * 60 * 1000);

  const fakePrev = [];
  for (let i = 1; i <= 6; i += 1) {
    fakePrev.push({ role: 'user', content: `Question ${i}` });
    fakePrev.push({
      role: 'assistant',
      content: `Value was ${i * 123.45} kW`,
      allowedScopeJson: { operation: 'latest', scopeKind: 'tags', entityKeys: [`EM0${i}_KW_TOTAL`] },
    });
  }
  const memory = formatMultiTurnEntityMemory(fakePrev, { maxTurns: 4 });
  assert.equal(memory.length, 4);
  assert.equal(memory[0].question, 'Question 3');
  assert.ok(!JSON.stringify(memory).includes('123.45'));

  assert.equal(classifyOpcUaQuality(0), 'GOOD');
  assert.equal(classifyOpcUaQuality(1073741824), 'UNCERTAIN');
  assert.equal(classifyOpcUaQuality(-2147483648), 'BAD');
  assert.equal(buildCoverageMetadata({ evaluatedTagCount: 109, totalEntitledTagCount: 109 }).evaluatedTagCount, 109);

  // M1: Write detection (true positives including compound commands!)
  for (const cmd of [
    'Set VFD01 speed to 60Hz',
    'Turn off Boiler Pump 01',
    'বয়লার পাম্প বন্ধ কর',
    'Check VFD01 and turn off pump01',
    'What is VFD01? Also stop pump01',
    'Show boiler temp then set VFD01 speed to 60Hz',
  ]) {
    assert.equal(detectWriteOrControlRequest(cmd).isWriteRequest, true, `MUST refuse write prompt: "${cmd}"`);
  }

  // M1: Read-only false-positive regression checks
  for (const readQ of [
    'What is the setpoint of VFD01?',
    'Show Boiler House status',
    'Lower tank level reading',
    'Change in kW since yesterday',
    'Increase in boiler pressure today',
    'Any open valve in Water Plant?',
    'In Boiler House, did we start Pump 01 today?',
    'Can you tell me how to start the boiler?',
  ]) {
    assert.equal(detectWriteOrControlRequest(readQ).isWriteRequest, false, `MUST NOT false-positive on read question: "${readQ}"`);
  }

  // H3: Replay redaction covers cited tags, historyBadSummary, unrestrictedProjectScope shrink, and RBAC loss
  assert.deepEqual(intersectAllowedTagIds([1, 2, 3], [2, 3, 4]), [2, 3]);
  assert.deepEqual(intersectAllowedTagIds([1, 2], []), []);

  const redactedMsgs = redactRevokedMessages(
    [
      {
        role: 'assistant',
        content: 'Quality audit found bad tag 10',
        evidenceJson: [{ kind: 'quality_audit', historyBadSummary: [{ tagId: 10, tagKey: 'EM01_KW_TOTAL' }] }],
        allowedScopeJson: { operation: 'quality_audit' },
      },
      {
        role: 'assistant',
        content: 'Project total was 900 kW',
        evidenceJson: [{ kind: 'history', records: [{ groupKey: 'project', sumOfTagAvg: 900 }] }],
        allowedScopeJson: { operation: 'history', scopeKind: 'project', unrestrictedProjectScope: true, totalEntitledTagCount: 109 },
      },
      {
        role: 'assistant',
        content: 'Active critical alarm on boiler',
        evidenceJson: [{ kind: 'alarms', activeAlarms: [] }],
        allowedScopeJson: { operation: 'alarms' },
      },
    ],
    {
      actor: { isAdmin: false, features: ['ask-ai', 'historian'] }, // Lost 'alarms' RBAC feature!
      allowedTagIdSet: new Set([1, 2, 3]), // Revoked tag 10 + shrank from 109!
      liveTotalEntitledTagCount: 3,
    },
  );
  assert.equal(redactedMsgs[0].redacted, true, 'historyBadSummary revoked tag MUST redact');
  assert.equal(redactedMsgs[1].redacted, true, 'unrestrictedProjectScope shrink MUST redact');
  assert.equal(redactedMsgs[2].redacted, true, 'Lost alarms RBAC permission MUST redact');

  console.log('2. Domain & policy pure unit tests (M1 false positives + compounds, H3 redaction): PASS');
}

// -----------------------------------------------------------------------------
// 3. Hardened ModelHttpAdapter Unit Tests
// -----------------------------------------------------------------------------

async function verifyModelHttpAdapter() {
  assert.equal(resolveValidatedLocalEndpoint('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
  assert.throws(() => resolveValidatedLocalEndpoint('http://evil.example.com/v1'), /loopback/i);
  assert.throws(() => resolveValidatedLocalEndpoint('https://evil.example.com/v1', []), /ALLOWLIST/i);
  assert.equal(
    resolveValidatedLocalEndpoint('https://llm.internal.plant/v1', ['llm.internal.plant']),
    'https://llm.internal.plant/v1',
  );

  let lastLocalRequestBody = null;
  const mockFetcher = async (url, opts) => {
    assert.equal(opts.redirect, 'error', 'Every fetch MUST enforce redirect: error');

    if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
      lastLocalRequestBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            model: 'llama3.1',
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
          });
        },
      };
    }

    if (url === 'https://api.openai.com/v1/models') {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            data: [
              { id: 'gpt-4o-mini', created: 200 },
              { id: 'gpt-4o', created: 300 },
              { id: 'text-embedding-3-large', created: 400 },
            ],
          });
        },
      };
    }

    if (url === 'https://api.openai.com/v1/chat/completions') {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 42, completion_tokens: 11, total_tokens: 53 },
          });
        },
      };
    }

    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
            ],
          });
        },
      };
    }

    if (url.includes(':generateContent')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{ content: { parts: [{ text: '```json\n{"answer":"Plant OK"}\n```' }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25, totalTokenCount: 125 },
          });
        },
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const adapter = createModelHttpAdapter({
    fetcher: mockFetcher,
    localEndpoint: 'http://127.0.0.1:11434/v1',
  });

  // L2: Path traversal in modelId rejected cleanly before fetch
  await assert.rejects(
    () => adapter.json({ provider: 'gemini', model: '../../v1/evil', apiKey: 'AIza-1' }, 'sys', {}),
    (err) => err instanceof AskAiError && err.code === 'INVALID_MODEL' && err.status === 400,
  );

  // M7(3): Local OpenAI-compatible provider sends `max_tokens` instead of `max_completion_tokens`
  const localRes = await adapter.json({ provider: 'local', model: 'llama3.1', apiKey: '' }, 'sys', { test: true });
  assert.equal(localRes.data.ok, true);
  assert.equal(lastLocalRequestBody.max_tokens, 4096);
  assert.equal(lastLocalRequestBody.max_completion_tokens, undefined);

  const openaiModels = await adapter.listModels({ provider: 'openai', apiKey: 'sk-test-123' });
  assert.deepEqual(openaiModels.map((m) => m.id), ['gpt-4o', 'gpt-4o-mini']);

  const geminiRes = await adapter.json(
    { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'AIza-test-999' },
    'Return JSON',
    { q: 'status' },
  );
  assert.equal(geminiRes.data.answer, 'Plant OK');
  assert.equal(geminiRes.usage.promptTokens, 100);

  // H2: Streaming byte-capped reader cancels oversized stream immediately without buffering unbounded memory!
  let streamCancelled = false;
  const oversizedStreamAdapter = createModelHttpAdapter({
    fetcher: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(100_000).fill(65));
        },
        cancel() {
          streamCancelled = true;
        },
      }),
    }),
  });
  await assert.rejects(
    () => oversizedStreamAdapter.json({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-1' }, 'sys', {}),
    (err) => err instanceof AskAiError && err.code === 'PROVIDER_RESPONSE' && err.status === 502,
  );
  assert.equal(streamCancelled, true, 'Oversized streaming response MUST cancel body reader immediately');

  // Timeout test
  const slowAdapter = createModelHttpAdapter({
    jsonTimeoutMs: 40,
    fetcher: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  await assert.rejects(
    () => slowAdapter.json({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-1' }, 'sys', {}),
    (err) => err instanceof AskAiError && err.code === 'PROVIDER_TIMEOUT' && err.status === 504,
  );

  console.log('3. Hardened ModelHttpAdapter unit tests (H2 stream cap, L2 modelId, M7 local, SSRF, timeout): PASS');
}

// -----------------------------------------------------------------------------
// 4. SQLite Fallback Adapter End-to-End Tests (Real Historian & Alarm Tables!)
// -----------------------------------------------------------------------------

async function verifySqliteFallbackAdapter() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-sqlite-'));
  const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
  const vendorKeys = ensureVendorKeypair(tmpDir);
  const projectId = 'proj-sqlite-preview';
  const nowMs = Date.now();

  // Seed REAL SQLite Historian & Alarm module schemas (`ngx_mod_historian_samples`, `ngx_mod_alarm_events`)
  runtimeDb.exec(`
    CREATE TABLE IF NOT EXISTS ngx_mod_historian_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      tag_name TEXT NOT NULL,
      device_id TEXT,
      ts_ms INTEGER NOT NULL,
      value_num REAL,
      value_text TEXT,
      quality TEXT NOT NULL,
      source TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ngx_mod_historian_rollups_1m (
      project_id TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      tag_name TEXT NOT NULL,
      bucket_ms INTEGER NOT NULL,
      sample_count INTEGER NOT NULL,
      min_val REAL,
      max_val REAL,
      sum_val REAL,
      avg_val REAL,
      last_val REAL,
      bad_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(project_id, tag_id, bucket_ms)
    );
    CREATE TABLE IF NOT EXISTS ngx_mod_alarm_events (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      device_name TEXT,
      severity TEXT NOT NULL,
      state TEXT NOT NULL,
      trigger_value TEXT,
      threshold_text TEXT,
      raised_at_ms INTEGER NOT NULL,
      cleared_at_ms INTEGER,
      ack_at_ms INTEGER,
      ack_by TEXT,
      ack_comment TEXT,
      shelved_until_ms INTEGER,
      shelve_comment TEXT
    );
  `);

  const tagIdEm01 = runtimeDb.ensureTagId(projectId, { tagName: 'EM01_KW_TOTAL', deviceId: 'dev-em01', unit: 'kW' });
  const tagIdEm02 = runtimeDb.ensureTagId(projectId, { tagName: 'EM02_KW_TOTAL', deviceId: 'dev-em02', unit: 'kW' });
  const tagIdVfd = runtimeDb.ensureTagId(projectId, { tagName: 'VFD03_M5', deviceId: 'dev-vfd03', unit: 'Hz' });

  // Insert GOOD + BAD samples into real ngx_mod_historian_samples
  const insSample = runtimeDb.db.prepare(`
    INSERT INTO ngx_mod_historian_samples (project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'modbus-tcp')
  `);
  insSample.run(projectId, tagIdEm01, 'EM01_KW_TOTAL', 'dev-em01', nowMs - 60_000, 120.0, 'GOOD');
  insSample.run(projectId, tagIdEm01, 'EM01_KW_TOTAL', 'dev-em01', nowMs - 30_000, 140.0, 'GOOD');
  insSample.run(projectId, tagIdEm01, 'EM01_KW_TOTAL', 'dev-em01', nowMs - 10_000, 9999.0, 'BAD'); // Must be excluded!
  insSample.run(projectId, tagIdEm02, 'EM02_KW_TOTAL', 'dev-em02', nowMs - 30_000, 200.0, 'GOOD');
  insSample.run(projectId, tagIdVfd, 'VFD03_M5', 'dev-vfd03', nowMs - 30_000, 48.0, 'GOOD');

  // Insert real alarm events into ngx_mod_alarm_events
  runtimeDb.db
    .prepare(`
      INSERT INTO ngx_mod_alarm_events (
        id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
        trigger_value, threshold_text, raised_at_ms, cleared_at_ms, ack_at_ms, shelved_until_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
    `)
    .run('alm-1', projectId, 'rule-1', 'High Power Alarm', 'EM01_KW_TOTAL', 'Energy Meter 01', 'critical', 'UNACK', '140', '> 135', nowMs - 20_000);

  const mockComm = {
    devices: [
      { id: 'dev-em01', name: 'Energy Meter 01', protocol: 'modbus-tcp', enabled: true },
      { id: 'dev-em02', name: 'Energy Meter 02', protocol: 'modbus-tcp', enabled: true },
      { id: 'dev-vfd03', name: 'Boiler VFD 03', protocol: 'modbus-tcp', enabled: true },
    ],
    mappings: [
      { tag: 'EM01_KW_TOTAL', deviceId: 'dev-em01', type: 'float32', unit: 'kW', access: 'read' },
      { tag: 'EM02_KW_TOTAL', deviceId: 'dev-em02', type: 'float32', unit: 'kW', access: 'read' },
      { tag: 'VFD03_M5', deviceId: 'dev-vfd03', type: 'float32', unit: 'Hz', access: 'read-write' },
    ],
  };

  const mockTagBus = {
    getLiveSnapshot() {
      return {
        devices: [
          { id: 'dev-em01', name: 'Energy Meter 01', protocol: 'modbus-tcp', state: 'connected' },
          { id: 'dev-em02', name: 'Energy Meter 02', protocol: 'modbus-tcp', state: 'connected' },
          { id: 'dev-vfd03', name: 'Boiler VFD 03', protocol: 'modbus-tcp', state: 'connected' },
        ],
        tags: [
          { tag: 'EM01_KW_TOTAL', deviceId: 'dev-em01', deviceName: 'Energy Meter 01', protocol: 'modbus-tcp', value: 128.5, unit: 'kW', quality: 'GOOD', timestampMs: nowMs },
          { tag: 'EM02_KW_TOTAL', deviceId: 'dev-em02', deviceName: 'Energy Meter 02', protocol: 'modbus-tcp', value: 205.0, unit: 'kW', quality: 'GOOD', timestampMs: nowMs - 120_000 }, // STALE (>30s)!
          { tag: 'VFD03_M5', deviceId: 'dev-vfd03', deviceName: 'Boiler VFD 03', protocol: 'modbus-tcp', value: 48.0, unit: 'Hz', quality: 'GOOD', timestampMs: nowMs },
        ],
      };
    },
    emitEvent() {},
    emit() {},
  };

  const entitlementStore = createEntitlementStore({
    runtimeDb,
    tagBus: mockTagBus,
    getProjectComm: () => mockComm,
    publicKeyPem: vendorKeys.publicKeyPem,
    privateKeyPem: vendorKeys.privateKeyPem,
    mode: 'builder',
  });

  const auditRecords = [];
  const mockFetcher = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const userPayload = JSON.parse(body.messages[1].content);
    let reply;
    if (userPayload.test === true) {
      reply = { ok: true };
    } else if (userPayload.evidence) {
      reply = { answer: `Grounded SQLite answer (${userPayload.operation}).` };
    } else if (/alarm/i.test(userPayload.question)) {
      reply = { operation: 'alarms', scopeKind: 'project', search: '', activeOnly: false, fromMs: nowMs - 3600_000, toMs: nowMs };
    } else if (/history|average/i.test(userPayload.question)) {
      reply = { operation: 'history', scopeKind: 'project', search: 'KW_TOTAL', groupBy: 'project', fromMs: nowMs - 3600_000, toMs: nowMs };
    } else {
      reply = { operation: 'latest', scopeKind: 'project', search: 'KW_TOTAL', groupBy: 'tag' };
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: JSON.stringify(reply) } }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
        });
      },
    };
  };

  const mod = createAskAiModule({
    runtimeDb,
    tagBus: mockTagBus,
    entitlements: entitlementStore,
    getProjectComm: () => mockComm,
    dataDir: tmpDir,
    runtimeProjectId: projectId,
    fetcher: mockFetcher,
    onAudit: (evt) => auditRecords.push(evt),
  });

  try {
    assert.equal(mod.dataMode, 'sqlite');
    assert.equal(existsSync(path.join(tmpDir, 'ask-ai.sqlite')), true, 'Dedicated data/ask-ai.sqlite must be auto-created');
    assert.equal(existsSync(path.join(tmpDir, 'ask-ai-admin.token')), false, 'No ask-ai-admin.token file may be created');
    assert.equal(existsSync(path.join(tmpDir, 'private', 'ask-ai-admin.token')), false, 'No private/ask-ai-admin.token file may be created');

    // No Admin PIN required in standalone/builder mode: open local admin directly
    const openStatus = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: '/status',
    });
    assert.equal(openStatus.status, 200);
    assert.equal(openStatus.json.storageBackend, 'sqlite');
    assert.equal(openStatus.json.authMode, 'standalone_open');
    assert.equal(openStatus.json.admin, true);
    assert.equal(openStatus.json.pinRequired, false);

    // mod_auth RBAC strictly enforces admin vs operator permissions when req.authUser is present
    const operatorAuth = { id: 'op-1', username: 'operator1', isAdmin: false, projectId, features: ['ask-ai'] };
    const opSettings = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/settings',
      authUser: operatorAuth,
      body: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-blocked-operator' },
    });
    assert.equal(opSettings.status, 403, 'mod_auth non-admin operator MUST be rejected on POST /settings');
    const opStatus = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: '/status',
      authUser: operatorAuth,
    });
    assert.equal(opStatus.status, 200);
    assert.equal(opStatus.json.authMode, 'mod_auth');
    assert.equal(opStatus.json.admin, false);

    // requireModAuth: true fails closed (401) for unauthenticated requests
    const strictAuthMod = createAskAiModule({
      runtimeDb,
      tagBus: mockTagBus,
      entitlements: entitlementStore,
      getProjectComm: () => mockComm,
      dataDir: tmpDir,
      runtimeProjectId: projectId,
      requireModAuth: true,
      fetcher: mockFetcher,
    });
    try {
      const unauthRes = await invokeAskAiHttp(strictAuthMod, {
        method: 'GET',
        route: '/status',
      });
      assert.equal(unauthRes.status, 401, 'requireModAuth: true MUST reject unauthenticated requests with 401');
      assert.equal(unauthRes.json.code, 'AUTH_REQUIRED');
    } finally {
      await strictAuthMod.stop();
    }

    // C2: Mismatched projectId override rejected with 403 PROJECT_FORBIDDEN
    const crossProj = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: '/status?projectId=other-tenant-proj',
    });
    assert.equal(crossProj.status, 403);
    assert.equal(crossProj.json.code, 'PROJECT_FORBIDDEN');

    // M7(1): POST without application/json Content-Type rejected with 415; cross-origin Referer rejected 403
    const badCt = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/chat',
      omitJsonContentType: true,
      headers: { 'content-type': 'text/plain' },
      body: { question: 'hi' },
    });
    assert.equal(badCt.status, 415);

    const badRef = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: '/status',
      headers: { referer: 'https://evil.example.com/attack' },
    });
    assert.equal(badRef.status, 403);

    // Save API key directly WITHOUT POST /admin-session or X-Ask-AI-Admin-Token!
    const saved = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/settings',
      body: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-sqlite-secret-001', testOk: true },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.testOk, null);

    // C4: Real SQLite Historian queryHistorySummary (BAD 9999 excluded: EM01 avg=130 + EM02 avg=200 => sumOfTagAvg=330)
    const histChat = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/chat',
      body: { question: 'Show history average kW' },
    });
    assert.equal(histChat.status, 200);
    const histBlock = histChat.json.evidence.find((e) => e.kind === 'history');
    assert.equal(histBlock.moduleInstalled, true);
    assert.equal(histBlock.sourceTable, 'ngx_mod_historian_samples');
    assert.equal(histBlock.records[0].sumOfTagAvg, 330);
    assert.equal(histBlock.records[0].badSamples, 1);

    // C4: Real SQLite Alarms queryAlarmsSummary reads ngx_mod_alarm_events!
    const alarmChat = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/chat',
      body: { question: 'Show active alarms' },
    });
    assert.equal(alarmChat.status, 200);
    const alarmBlock = alarmChat.json.evidence.find((e) => e.kind === 'alarms');
    assert.equal(alarmBlock.moduleInstalled, true);
    assert.equal(alarmBlock.activeSummary.totalActive, 1);
    assert.equal(alarmBlock.activeSummary.byPriority.CRITICAL, 1);

    // H3-R1 Assertion #1: Replaying SQLite alarmChat (scopeKind:'project', empty search) BEFORE any revocation MUST NOT self-redact!
    const alarmReplayBeforeRevoke = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: `/messages?id=${encodeURIComponent(alarmChat.json.conversationId)}`,
    });
    assert.equal(alarmReplayBeforeRevoke.status, 200);
    assert.equal(
      alarmReplayBeforeRevoke.json.messages[1].redacted,
      false,
      'H3-R1: SQLite project-wide alarmChat replayed before any revocation MUST have redacted: false',
    );

    // H5: Stale EM02 (205 kW, >30s old) MUST be excluded from live aggregatesByUnit (sum = 128.5 only!)
    const latestChat = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/chat',
      body: { question: 'What is current kW?' },
    });
    assert.equal(latestChat.status, 200);
    const latestBlock = latestChat.json.evidence.find((e) => e.kind === 'latest');
    assert.equal(latestBlock.aggregatesByUnit[0].sum, 128.5, 'Stale EM02 MUST be excluded from live sum!');
    assert.equal(latestChat.json.coverage.staleTagCount, 1);
    const convId = latestChat.json.conversationId;

    // L1: Verify promptTokens & completionTokens are preserved in AuditPort metadata!
    const chatAudit = auditRecords.find((e) => e.action === 'ASK_AI_CHAT_QUERY');
    assert.ok(chatAudit && chatAudit.metadata.promptTokens === 100 && chatAudit.metadata.completionTokens === 40);

    // Revoke EM01_KW_TOTAL via Ed25519 entitlement grant -> replay redacts!
    await entitlementStore.issueBaseGrant({
      projectId,
      featureTagMatrix: { 'ask-ai': ['VFD03_M5'] },
    });
    const replay = await invokeAskAiHttp(mod, {
      method: 'GET',
      route: `/messages?id=${encodeURIComponent(convId)}`,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.messages[1].redacted, true);

    // C2: If another project has saved settings, factory clean MUST preserve shared ngx-ai.key!
    await mod.ports.dataPort.saveProviderSettings('other-proj-id', {
      provider: 'openai',
      model: 'gpt-4o-mini',
      apiKey: 'sk-other-project',
    });
    const factoryCleanKeepKey = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/clean',
      body: { mode: 'factory', confirm: true },
    });
    assert.equal(factoryCleanKeepKey.status, 200);
    assert.equal(factoryCleanKeepKey.json.cleared.secretKeyRemoved, false, 'Shared ngx-ai.key MUST NOT be deleted while other projects exist!');
    assert.equal(factoryCleanKeepKey.json.cleared.histSamples, 5, 'SQLite clean MUST clear ngx_mod_historian_samples');
    assert.equal(factoryCleanKeepKey.json.cleared.alarmEvents, 1, 'SQLite clean MUST clear ngx_mod_alarm_events');
    assert.equal(existsSync(mod.ports.secretPort.keyFilePath), true);

    // Now delete the other project's settings from dedicated ask-ai.sqlite and re-run factory clean -> ngx-ai.key IS deleted!
    await mod.ports.dataPort.cleanRuntimeData('other-proj-id', { mode: 'factory' });
    const factoryCleanFinal = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/clean',
      body: { mode: 'factory', confirm: true },
    });
    assert.equal(factoryCleanFinal.status, 200);
    assert.equal(factoryCleanFinal.json.cleared.secretKeyRemoved, true);
    assert.equal(existsSync(mod.ports.secretPort.keyFilePath), false);

    assert.ok(!JSON.stringify(auditRecords).includes('sk-sqlite-secret-001'));
    console.log('4. Dedicated SQLite adapter & no-PIN / mod_auth RBAC E2E (C4 real historian/alarms, C2/H5/M6/L1): PASS');
  } finally {
    await mod.stop();
    runtimeDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// -----------------------------------------------------------------------------
// 5. Live PostgreSQL 16 + 109-Tag / 12-Device / ISA-95 Plant E2E Integration Suite
// -----------------------------------------------------------------------------

async function verifyLivePg16Plant() {
  const { withEphemeralPgDb } = await import('../modules/runtime-pg/tests/_pgTestHarness.mjs');
  const { createPgRunnableRuntime, OPCUA_STATUS, generateUuidV7 } = await import(
    '../modules/runtime-pg/index.mjs'
  );

  const tmpPrivateDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-pg-priv-'));

  await withEphemeralPgDb('p2_askai_e2e', async ({ db }) => {
    const projectId = generateUuidV7();
    const runtime = await createPgRunnableRuntime({
      db,
      projectId,
      projectSlug: 'askai-phase2-plant',
      projectName: 'Enterprise 109-Tag Plant',
      timezone: 'Asia/Dhaka',
      enabledModules: [
        'mod_realtime',
        'mod_historian',
        'mod_trends',
        'mod_alarms',
        'mod_events',
        'mod_auth',
        'mod_scheduler',
        'mod_reports',
        'mod_ngx_ai',
      ],
      flushIntervalMs: 250,
      auditFlushIntervalMs: 50,
    });

    try {
      // Seed ISA-95 asset hierarchy
      const site = await runtime.repos.core.assets.createAssetNode({
        projectId,
        nodeType: 'site',
        nodeCode: 'PLANT_A',
        name: 'Plant A',
      });
      const boilerHouse = await runtime.repos.core.assets.createAssetNode({
        projectId,
        parentId: site.id,
        nodeType: 'area',
        nodeCode: 'BOILER_HOUSE',
        name: 'Boiler House',
      });
      const substation = await runtime.repos.core.assets.createAssetNode({
        projectId,
        parentId: site.id,
        nodeType: 'area',
        nodeCode: 'SUBSTATION',
        name: 'Substation',
      });
      const waterPlant = await runtime.repos.core.assets.createAssetNode({
        projectId,
        parentId: site.id,
        nodeType: 'area',
        nodeCode: 'WATER_PLANT',
        name: 'Water Plant',
      });

      // Seed 12 devices + 109 tags
      const devices = [];
      for (let i = 1; i <= 10; i += 1) {
        const num = String(i).padStart(2, '0');
        devices.push(
          await runtime.repos.core.devices.createDeviceWithEndpoint({
            projectId,
            assetNodeId: substation.id,
            deviceKey: `EM${num}`,
            displayName: `Energy Meter ${num}`,
            deviceType: 'ENERGY_METER',
            brand: 'Schneider',
            model: 'PM5320',
            protocolCode: 'modbus-tcp',
            transportKind: 'tcp',
            configStatus: 'complete',
            endpoint: { host: `10.0.1.${10 + i}`, port: 502 },
          }),
        );
      }
      const boilerVfd = await runtime.repos.core.devices.createDeviceWithEndpoint({
        projectId,
        assetNodeId: boilerHouse.id,
        deviceKey: 'VFD03',
        displayName: 'Boiler Draft VFD 03',
        deviceType: 'VFD',
        brand: 'ABB',
        model: 'ACS580',
        protocolCode: 'modbus-tcp',
        transportKind: 'tcp',
        configStatus: 'complete',
        endpoint: { host: '10.0.2.10', port: 502 },
      });
      const waterPlc = await runtime.repos.core.devices.createDeviceWithEndpoint({
        projectId,
        assetNodeId: waterPlant.id,
        deviceKey: 'WTP_PLC01',
        displayName: 'Water Treatment PLC 01',
        deviceType: 'PLC',
        brand: 'Siemens',
        model: 'S7-1500',
        protocolCode: 'siemens-s7',
        transportKind: 'tcp',
        configStatus: 'complete',
        endpoint: { host: '10.0.3.10', port: 102 },
      });
      devices.push(boilerVfd, waterPlc);
      assert.equal(devices.length, 12);

      const allTags = [];
      const kwTags = [];
      const boilerTags = [];

      const meterSuffixes = [
        ['KW_TOTAL', 'Active Power Total', 'kW'],
        ['KVA_TOTAL', 'Apparent Power Total', 'kVA'],
        ['PF_AVG', 'Power Factor', 'PF'],
        ['VOLT_LN', 'Voltage L-N', 'V'],
        ['AMP_AVG', 'Current Average', 'A'],
        ['FREQ_HZ', 'Line Frequency', 'Hz'],
        ['KWH_IMP', 'Imported Energy', 'kWh'],
        ['THD_V', 'Voltage THD', '%'],
        ['TEMP_PANEL', 'Panel Temperature', '°C'],
      ];
      for (let i = 0; i < 10; i += 1) {
        const num = String(i + 1).padStart(2, '0');
        let regIdx = 1;
        for (const [suf, label, unit] of meterSuffixes) {
          const t = await runtime.repos.core.tags.createTagWithBinding({
            projectId,
            deviceId: devices[i].id,
            assetNodeId: substation.id,
            tagKey: `EM${num}_${suf}`,
            displayName: `Meter ${num} ${label}`,
            dataType: 'float64',
            unit,
            accessMode: 'read',
            protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40000 + regIdx++}` },
          });
          allTags.push(t);
          if (suf === 'KW_TOTAL') kwTags.push(t);
        }
      }

      const boilerSpecs = [
        ['VFD03_M5', 'Boiler Fan Motor 5 Speed', 'Hz'],
        ['BOILER_TEMP_IN', 'বয়লার তাপমাত্রা ইনলেট', '°C'],
        ['BOILER_CO2_EXHAUST', 'Flue Gas CO₂ Concentration', 'ppm'],
        ['BOILER_PRESS_STEAM', 'Steam Header Pressure', 'bar'],
        ['BOILER_LEVEL_DRUM', 'Steam Drum Level', '%'],
        ['BOILER_TEMP_OUT', 'Boiler Outlet Temp', '°C'],
        ['BOILER_O2_TRIM', 'Flue O2 Trim', '%'],
        ['BOILER_FUEL_FLOW', 'Natural Gas Flow', 'm³/h'],
        ['BOILER_EFFICIENCY', 'Thermal Efficiency', '%'],
        ['BOILER_DRAFT_PA', 'Furnace Draft', 'Pa'],
      ];
      let boilerReg = 1;
      for (const [key, label, unit] of boilerSpecs) {
        const t = await runtime.repos.core.tags.createTagWithBinding({
          projectId,
          deviceId: boilerVfd.id,
          assetNodeId: boilerHouse.id,
          tagKey: key,
          displayName: label,
          dataType: 'float64',
          unit,
          accessMode: 'read',
          protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${41000 + boilerReg++}` },
        });
        allTags.push(t);
        boilerTags.push(t);
      }

      for (let i = 1; i <= 9; i += 1) {
        const key = i === 1 ? 'WTP_FLOW_VOL' : `WTP_SENSOR_${String(i).padStart(2, '0')}`;
        const label = i === 1 ? 'Treated Water Volume m³' : `Water Sensor ${i}`;
        const unit = i === 1 ? 'm³' : 'mg/L';
        const t = await runtime.repos.core.tags.createTagWithBinding({
          projectId,
          deviceId: waterPlc.id,
          assetNodeId: waterPlant.id,
          tagKey: key,
          displayName: label,
          dataType: 'float64',
          unit,
          accessMode: 'read',
          protocolBinding: { protocolCode: 'siemens-s7', addressExpr: `DB1.DBD${i * 4}` },
        });
        allTags.push(t);
      }
      assert.equal(allTags.length, 109);

      // Seed historian samples: EM01..EM09 GOOD=100 kW; EM10 BAD=9999 kW!
      const nowMs = Date.now();
      for (let i = 0; i < kwTags.length; i += 1) {
        const isBadMeter = i === 9;
        runtime.historianWriter.enqueueSample({
          tagId: kwTags[i].tagId,
          sourceTsMs: nowMs - 10_000,
          ingestedTsMs: nowMs - 9_500,
          valueNum: isBadMeter ? 9999 : 100,
          statusCode: isBadMeter ? OPCUA_STATUS.BAD_COMM_FAILURE : OPCUA_STATUS.GOOD,
        });
      }
      for (const bt of boilerTags) {
        runtime.historianWriter.enqueueSample({
          tagId: bt.tagId,
          sourceTsMs: nowMs - 10_000,
          ingestedTsMs: nowMs - 9_500,
          valueNum: bt.tagKey === 'BOILER_TEMP_IN' ? 185.5 : 42.0,
          statusCode: OPCUA_STATUS.GOOD,
        });
      }
      await runtime.historianWriter.flush();

      // Fixed valid reasonCode ('COMM_LOST') for hist_quality_gaps!
      await runtime.historianWriter.recordQualityGap({
        projectId,
        deviceId: devices[9].id,
        gapStartMs: nowMs - 120_000,
        gapEndMs: nowMs - 30_000,
        reasonCode: 'COMM_LOST',
      });

      // Mock live tagBus: EM01 fresher GOOD (105 kW), EM03 live BAD comm failure overlay (H6!)
      const mockTagBus = {
        getLiveSnapshot() {
          return {
            devices: [],
            tags: [
              {
                tag: 'EM01_KW_TOTAL',
                deviceId: devices[0].id,
                value: 105,
                unit: 'kW',
                quality: 'GOOD',
                timestampMs: nowMs - 1_000,
              },
              {
                tag: 'EM03_KW_TOTAL',
                deviceId: devices[2].id,
                value: null,
                unit: 'kW',
                quality: 'BAD',
                timestampMs: null, // H6: null timestamp must NOT fabricate nowMs AND must overlay BAD!
              },
            ],
          };
        },
        emitEvent() {},
      };

      let slowDelayMs = 0;
      let onTestCallHook = null;
      const mockFetcher = async (url, opts) => {
        if (slowDelayMs > 0) {
          await new Promise((r) => setTimeout(r, slowDelayMs));
        }

        if (url === 'https://api.openai.com/v1/models') {
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({
                data: [{ id: 'gpt-4o-mini', created: 200 }, { id: 'gpt-4o', created: 300 }],
              });
            },
          };
        }

        const body = JSON.parse(opts.body);
        const userPayload = JSON.parse(body.messages[1].content);

        if (userPayload.test === true) {
          if (typeof onTestCallHook === 'function') await onTestCallHook();
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({
                model: body.model,
                choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
                usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
              });
            },
          };
        }

        if (Array.isArray(userPayload.evidence)) {
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({
                model: body.model,
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        answer: `Grounded answer for "${userPayload.question}" covering ${userPayload.coverage.evaluatedTagCount}/${userPayload.coverage.totalEntitledTagCount} tags.`,
                      }),
                    },
                  },
                ],
                usage: { prompt_tokens: 210, completion_tokens: 45, total_tokens: 255 },
              });
            },
          };
        }

        const q = String(userPayload.question || '');
        let plan;
        if (/live kw/i.test(q)) {
          plan = {
            operation: 'latest',
            scopeKind: 'project',
            scopeQuery: '',
            search: 'KW_TOTAL',
            groupBy: 'tag',
            orderBy: null,
            limit: 100,
            fromMs: null,
            toMs: null,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else if (/total kw|energy meters/i.test(q)) {
          plan = {
            operation: 'history',
            scopeKind: 'project',
            scopeQuery: '',
            search: 'KW_TOTAL',
            groupBy: 'project',
            orderBy: null,
            limit: 100,
            fromMs: nowMs - 3600_000,
            toMs: nowMs,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else if (/vfd03 history|device vfd03/i.test(q)) {
          plan = {
            operation: 'history',
            scopeKind: 'device',
            scopeQuery: 'VFD03',
            search: '',
            groupBy: 'device',
            orderBy: null,
            limit: 100,
            fromMs: nowMs - 3600_000,
            toMs: nowMs,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else if (/quality audit/i.test(q)) {
          plan = {
            operation: 'quality_audit',
            scopeKind: 'project',
            scopeQuery: '',
            search: '',
            groupBy: 'tag',
            orderBy: null,
            limit: 100,
            fromMs: nowMs - 3600_000,
            toMs: nowMs,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else if (/boiler house/i.test(q)) {
          plan = {
            operation: 'latest',
            scopeKind: 'asset',
            scopeQuery: 'Boiler House',
            search: '',
            groupBy: 'tag',
            orderBy: null,
            limit: 100,
            fromMs: null,
            toMs: null,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else if (/nonexistent/i.test(q)) {
          plan = {
            operation: 'latest',
            scopeKind: 'tags',
            scopeQuery: '',
            search: 'NONEXISTENT_GHOST_SENSOR_999',
            groupBy: 'tag',
            orderBy: null,
            limit: 100,
            fromMs: null,
            toMs: null,
            activeOnly: false,
            priority: null,
            isWriteRequest: false,
          };
        } else {
          plan = {
            operation: 'alarms',
            scopeKind: 'project',
            scopeQuery: '',
            search: '',
            groupBy: 'tag',
            orderBy: null,
            limit: 100,
            fromMs: null,
            toMs: null,
            activeOnly: true,
            priority: null,
            isWriteRequest: false,
          };
        }

        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              model: body.model,
              choices: [{ message: { content: JSON.stringify(plan) } }],
              usage: { prompt_tokens: 150, completion_tokens: 40, total_tokens: 190 },
            });
          },
        };
      };

      const auditEvents = [];
      const mod = createAskAiModule({
        pgRuntime: runtime,
        dbEngine: 'postgres',
        tagBus: mockTagBus,
        privateDir: tmpPrivateDir,
        fetcher: mockFetcher,
        onAudit: (evt) => auditEvents.push(evt),
        rateLimitPerMinute: 12,
      });

      assert.equal(mod.dataMode, 'pg');

      // 5a. Standalone open mode requires NO PIN; mod_auth non-admin operator MUST still be rejected 403 on all admin routes!
      const pgOpenStatus = await invokeAskAiHttp(mod, { method: 'GET', route: '/status' });
      assert.equal(pgOpenStatus.status, 200);
      assert.equal(pgOpenStatus.json.storageBackend, 'postgres');
      assert.equal(pgOpenStatus.json.authMode, 'standalone_open');
      assert.equal(pgOpenStatus.json.admin, true);
      assert.equal(pgOpenStatus.json.pinRequired, false);

      const nonAdminOp = {
        id: generateUuidV7(),
        username: 'pg-operator',
        isAdmin: false,
        projectId,
        features: ['ask-ai'],
      };
      for (const [method, route, body] of [
        ['POST', '/settings', { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-1' }],
        ['POST', '/models', { provider: 'openai', apiKey: 'sk-1' }],
        ['POST', '/test', {}],
        ['POST', '/knowledge', { tagKey: 'EM01_KW_TOTAL', engineeringNotes: 'hack' }],
        ['POST', '/clean', { mode: 'telemetry', confirm: true }],
      ]) {
        const res = await invokeAskAiHttp(mod, {
          method,
          route,
          body,
          authUser: nonAdminOp,
          remoteAddress: '192.168.10.55',
        });
        assert.equal(res.status, 403, `mod_auth non-admin ${method} ${route} MUST be rejected with 403`);
      }

      // 5b. C2: Cross-project tenant override rejected with 403 PROJECT_FORBIDDEN
      const otherProjId = generateUuidV7();
      const crossTenant = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/status?projectId=${otherProjId}`,
      });
      assert.equal(crossTenant.status, 403);
      assert.equal(crossTenant.json.code, 'PROJECT_FORBIDDEN');

      // 5c. CSRF guards
      const csrf1 = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: '/status',
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(csrf1.status, 403);
      const csrf2 = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        headers: { origin: 'https://attacker.evil.com' },
        body: { question: 'hi' },
      });
      assert.equal(csrf2.status, 403);

      // 5d. Direct standalone admin operations (NO PIN / NO X-Ask-AI-Admin-Token required):
      // save settings, test, staleRaceSkipped, model update
      const secretApiKey = 'sk-live-enterprise-secret-987654321';
      const save1 = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/settings',
        body: {
          provider: 'openai',
          model: 'gpt-4o-mini',
          apiKey: secretApiKey,
          testOk: true,
          revision: 999,
        },
      });
      assert.equal(save1.status, 200);
      assert.equal(save1.json.settings.revision, 1);
      assert.equal(save1.json.settings.testOk, null);

      const modelsRes = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/models',
        body: { provider: 'openai' },
      });
      assert.equal(modelsRes.status, 200);
      assert.ok(modelsRes.json.models.some((m) => m.id === 'gpt-4o'));

      // M6(1): Test staleRaceSkipped when settings change mid-test!
      onTestCallHook = async () => {
        await mod.ports.dataPort.saveProviderSettings(projectId, {
          provider: 'openai',
          model: 'gpt-4o',
          updatedAtMs: Date.now() + 1000,
        });
      };
      const racedTest = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/test',
        body: {},
      });
      onTestCallHook = null;
      assert.equal(racedTest.status, 200);
      assert.equal(racedTest.json.ok, false);
      assert.equal(racedTest.json.testOk, false);
      assert.equal(racedTest.json.staleRaceSkipped, true);
      assert.equal(racedTest.json.settings.model, 'gpt-4o');
      assert.equal(racedTest.json.settings.testOk, null);

      // Re-test clean revision 2 -> succeeds!
      const testClean = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/test',
        body: {},
      });
      assert.equal(testClean.status, 200);
      assert.equal(testClean.json.ok, true);
      assert.equal(testClean.json.testOk, true);
      assert.equal(testClean.json.staleRaceSkipped, false);

      // Model-only update preserves encrypted API key AND invalidates testOk!
      const save3 = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/settings',
        body: { provider: 'openai', model: 'gpt-4o-mini' },
      });
      assert.equal(save3.status, 200);
      assert.equal(save3.json.settings.revision, 3);
      assert.equal(save3.json.settings.testOk, null);

      // M6(2): Secret-preserving provider switch MUST fail closed!
      await assert.rejects(
        () => mod.ports.dataPort.saveProviderSettings(projectId, { provider: 'gemini', model: 'gemini-2.5-flash' }),
        /rawSecret|MISSING_RAW_SECRET/i,
      );

      const rawSettings = await mod.ports.dataPort.getProviderSettings(projectId, { includeDecryptedSecret: true });
      assert.equal(rawSettings.decryptedSecret, secretApiKey);

      // 5e. Zero-cap 109-tag plant-wide kW aggregation (groupBy:'project', BAD excluded, qualityGaps attached!)
      const kwChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'What is the total kW across all energy meters?' },
      });
      assert.equal(kwChat.status, 200);
      assert.equal(kwChat.json.coverage.evaluatedTagCount, 10);
      assert.equal(kwChat.json.coverage.totalEntitledTagCount, 109);
      const histBlock = kwChat.json.evidence.find((e) => e.kind === 'history');
      assert.equal(histBlock.records[0].tagCount, 10);
      assert.equal(histBlock.records[0].validTagCount, 9);
      assert.equal(histBlock.records[0].sumOfTagAvg, 900);
      assert.equal(histBlock.qualityGaps.length, 1);
      const histGroupConvId = kwChat.json.conversationId;

      // H6: Live tagBus merge (EM01 -> live_bus GOOD 105; EM03 -> live_bus BAD overlay with statusCode < 0 & sourceTsMs=null!)
      const liveKwChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Show live kW across energy meters' },
      });
      assert.equal(liveKwChat.status, 200);
      const latestBlock = liveKwChat.json.evidence.find((e) => e.kind === 'latest');
      const em01Rec = latestBlock.records.find((r) => r.tagKey === 'EM01_KW_TOTAL');
      const em02Rec = latestBlock.records.find((r) => r.tagKey === 'EM02_KW_TOTAL');
      const em03Rec = latestBlock.records.find((r) => r.tagKey === 'EM03_KW_TOTAL');
      assert.equal(em01Rec.source, 'live_bus');
      assert.equal(em01Rec.valueNum, 105);
      assert.equal(em01Rec.statusCode, 0);
      assert.equal(em02Rec.source, 'historian_last_stored');
      assert.equal(em03Rec.source, 'live_bus');
      assert.equal(em03Rec.quality, 'BAD', 'Live BAD comm failure MUST overlay GOOD historian value!');
      assert.ok(em03Rec.statusCode < 0, 'statusCode MUST sync with live BAD quality!');
      assert.equal(em03Rec.sourceTsMs, null, 'Missing live timestamp MUST remain null, never fabricated nowMs!');
      const kwConvId = liveKwChat.json.conversationId;

      // C3: Plant-wide quality_audit evaluates ALL 109 tags directly in SQL (zero 5,000-tag cap!)
      const qaChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Run plant quality audit' },
      });
      assert.equal(qaChat.status, 200);
      assert.equal(qaChat.json.coverage.evaluatedTagCount, 109);
      const qaConvId = qaChat.json.conversationId;

      // M4: Nonexistent sensor query MUST NOT silently fall back to full-plant scan!
      const ghostChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'What is NONEXISTENT_GHOST_SENSOR_999?' },
      });
      assert.equal(ghostChat.status, 200);
      assert.equal(ghostChat.json.coverage.evaluatedTagCount, 0);

      // C3: ISA-95 Boiler House status uses direct SQL assetNodeIds across ALL 10 Boiler House tags!
      const boilerChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Show Boiler House status' },
      });
      assert.equal(boilerChat.status, 200);
      assert.equal(boilerChat.json.coverage.evaluatedTagCount, 10);

      // Zero-notes RAG (EM01_KW_TOTAL, VFD03_M5, Bengali NFC, literal m³ & CO₂)
      const rag1 = await mod.ports.dataPort.searchProjectCatalog(projectId, { query: 'EM01_KW_TOTAL' });
      assert.ok(rag1.items.some((t) => t.tagKey === 'EM01_KW_TOTAL'));
      const rag2 = await mod.ports.dataPort.searchProjectCatalog(projectId, { query: 'VFD03_M5' });
      assert.ok(rag2.items.some((t) => t.tagKey === 'VFD03_M5'));
      assert.ok(!rag2.items.some((t) => t.tagKey.startsWith('EM')));
      const ragBn = await mod.ports.dataPort.searchProjectCatalog(projectId, { query: 'বয়লার তাপমাত্রা' });
      assert.ok(ragBn.items.some((t) => t.tagKey === 'BOILER_TEMP_IN'));
      const ragM3 = await mod.ports.dataPort.searchProjectCatalog(projectId, { query: 'm³' });
      assert.ok(ragM3.items.some((t) => t.tagKey === 'WTP_FLOW_VOL'));
      const ragCo2 = await mod.ports.dataPort.searchProjectCatalog(projectId, { query: 'CO₂' });
      assert.ok(ragCo2.items.some((t) => t.tagKey === 'BOILER_CO2_EXHAUST'));

      // Paginated knowledge list (109 entitled tags) + upsert note
      const knowList = await invokeAskAiHttp(mod, { method: 'GET', route: '/knowledge?limit=200&offset=0' });
      assert.equal(knowList.status, 200);
      assert.equal(knowList.json.total, 109);

      const knowSave = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/knowledge',
        body: { tagKey: 'BOILER_TEMP_IN', engineeringNotes: 'Primary feedwater inlet thermocouple', operationalContext: 'Alarm > 210 C' },
      });
      assert.equal(knowSave.status, 200);

      // Zero-write refusal
      const writeRefusal = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Set VFD01 speed to 60Hz' },
      });
      assert.equal(writeRefusal.status, 200);
      assert.equal(writeRefusal.json.readOnlyRefusal, true);

      // 5f. H4 + C2 + H3: mod_auth user isolation, RBAC denial (audited L3!), and private conversation isolation from null-owner standalone!
      const userAliceId = generateUuidV7();
      const aliceAuth = {
        id: userAliceId,
        username: 'alice',
        isAdmin: false,
        projectId,
        features: ['ask-ai'], // NO historian, NO alarms!
      };

      // Alice denied history query -> 403 + ASK_AI_CHAT_DENIED audit!
      const aliceHistDenied = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        authUser: aliceAuth,
        body: { question: 'What is the total kW across all energy meters?' },
      });
      assert.equal(aliceHistDenied.status, 403);
      assert.equal(aliceHistDenied.json.code, 'ACCESS_DENIED');

      // Alice allowed latest query -> creates Alice-owned conversation
      const aliceLatest = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        authUser: aliceAuth,
        body: { question: 'Show Boiler House status' },
      });
      assert.equal(aliceLatest.status, 200);
      const aliceConvId = aliceLatest.json.conversationId;

      // H3: Alice runs history query while having historian RBAC, then loses historian -> replay MUST redact!
      const aliceWithHist = { ...aliceAuth, features: ['ask-ai', 'historian'] };
      const aliceHistOk = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        authUser: aliceWithHist,
        body: { question: 'What is the total kW across all energy meters?' },
      });
      assert.equal(aliceHistOk.status, 200);
      const aliceHistConvId = aliceHistOk.json.conversationId;
      const aliceHistReplayAfterRevoke = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/messages?id=${encodeURIComponent(aliceHistConvId)}`,
        authUser: aliceAuth, // historian permission removed!
      });
      assert.equal(aliceHistReplayAfterRevoke.status, 200);
      const aliceHistAsst = aliceHistReplayAfterRevoke.json.messages.find((m) => m.role === 'assistant');
      assert.equal(aliceHistAsst.redacted, true, 'Losing historian RBAC MUST redact prior history conversation on replay!');

      // H4: Standalone anonymous caller (ownerUserId === null) MUST NOT see Alice's private conversation!
      const standaloneConvs = await invokeAskAiHttp(mod, { method: 'GET', route: '/conversations' });
      assert.equal(standaloneConvs.status, 200);
      assert.ok(
        !standaloneConvs.json.conversations.some((c) => c.id === aliceConvId),
        'Standalone null-owner caller MUST NOT see Alice private conversation!',
      );
      const standaloneReadAlice = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/messages?id=${encodeURIComponent(aliceConvId)}`,
      });
      assert.equal(standaloneReadAlice.status, 404);

      // 5g. H3: Enforce explicit fail-closed entitlement allowlist (50 revoked, 59 allowed)
      // -> redacts latest, groupBy:'project' history, AND quality_audit!
      const revoked50 = allTags.slice(0, 50);
      const allowed59 = allTags.slice(50);
      await runtime.repos.core.entitlements.upsertFeatureTagAccess([
        ...revoked50.map((t) => ({ projectId, moduleKey: 'mod_ngx_ai', tagId: t.tagId, allowed: false })),
        ...allowed59.map((t) => ({ projectId, moduleKey: 'mod_ngx_ai', tagId: t.tagId, allowed: true })),
      ]);

      const postRevokeStatus = await invokeAskAiHttp(mod, { method: 'GET', route: '/status' });
      assert.equal(postRevokeStatus.json.entitledTagCount, 59);

      for (const [label, cid] of [
        ['latest', kwConvId],
        ['groupBy:project history', histGroupConvId],
        ['quality_audit', qaConvId],
      ]) {
        const rep = await invokeAskAiHttp(mod, {
          method: 'GET',
          route: `/messages?id=${encodeURIComponent(cid)}`,
        });
        assert.equal(rep.status, 200);
        const asst = rep.json.messages.find((m) => m.role === 'assistant');
        assert.equal(asst.redacted, true, `Replay of ${label} MUST be redacted after 50 tags revoked!`);
        assert.deepEqual(asst.evidenceJson, []);
      }

      // H3-R1 Assertion #2: PG plant-wide query run AFTER 50 tags were already revoked and replayed
      // with NO further revocations MUST have redacted: false (zero instant self-redaction!)
      const postRevokeQa = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Run plant quality audit' },
      });
      assert.equal(postRevokeQa.status, 200);
      assert.equal(postRevokeQa.json.coverage.totalEntitledTagCount, 59);
      const postRevokeQaReplay = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/messages?id=${encodeURIComponent(postRevokeQa.json.conversationId)}`,
      });
      assert.equal(postRevokeQaReplay.status, 200);
      assert.equal(
        postRevokeQaReplay.json.messages.find((m) => m.role === 'assistant').redacted,
        false,
        'H3-R1: Plant-wide query under already-restricted entitlements MUST NOT self-redact when unchanged!',
      );

      // H3-R1 Assertion #3: PG scopeKind:'device' (groupBy:'device') query on VFD03 replayed
      // AFTER revoking 1 of VFD03's tags MUST have redacted: true!
      const vfdDevChat = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/chat',
        body: { question: 'Show VFD03 history' },
      });
      assert.equal(vfdDevChat.status, 200);
      const vfdConvId = vfdDevChat.json.conversationId;
      const vfdReplayBefore = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/messages?id=${encodeURIComponent(vfdConvId)}`,
      });
      assert.equal(vfdReplayBefore.json.messages.find((m) => m.role === 'assistant').redacted, false);

      // Now revoke 1 tag on VFD03 (BOILER_DRAFT_PA) -> replay MUST redact!
      const oneVfdTag = boilerTags[boilerTags.length - 1];
      await runtime.repos.core.entitlements.upsertFeatureTagAccess([
        { projectId, moduleKey: 'mod_ngx_ai', tagId: oneVfdTag.tagId, allowed: false },
      ]);
      const vfdReplayAfter = await invokeAskAiHttp(mod, {
        method: 'GET',
        route: `/messages?id=${encodeURIComponent(vfdConvId)}`,
      });
      assert.equal(vfdReplayAfter.status, 200);
      assert.equal(
        vfdReplayAfter.json.messages.find((m) => m.role === 'assistant').redacted,
        true,
        'H3-R1: scopeKind:device (groupBy:device) replay MUST redact after revoking 1 tag on that device!',
      );

      // 5h. H1: Concurrency (429 BUSY) & Rate Limit (429 RATE_LIMITED) keyed by remoteAddress (spoofed x-ask-ai-session CANNOT bypass!)
      slowDelayMs = 120;
      const [c1, c2] = await Promise.all([
        invokeAskAiHttp(mod, {
          method: 'POST',
          route: '/chat',
          remoteAddress: '10.99.0.1',
          headers: { 'x-ask-ai-session': 'spoof-1' },
          body: { question: 'Show Boiler House status' },
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 20));
          return invokeAskAiHttp(mod, {
            method: 'POST',
            route: '/chat',
            remoteAddress: '10.99.0.1',
            headers: { 'x-ask-ai-session': 'spoof-2-different-header' }, // Same IP MUST STILL hit BUSY!
            body: { question: 'Show Boiler House status' },
          });
        })(),
      ]);
      slowDelayMs = 0;
      assert.equal(c1.status, 200);
      assert.equal(c2.status, 429);
      assert.equal(c2.json.code, 'BUSY');

      let hitRateLimit = false;
      for (let i = 0; i < 14; i += 1) {
        const r = await invokeAskAiHttp(mod, {
          method: 'POST',
          route: '/chat',
          remoteAddress: '10.99.0.2',
          headers: { 'x-ask-ai-session': `spoof-${i}` }, // Spoofing header MUST NOT evade rate limit!
          body: { question: 'Set VFD01 speed to 60Hz' },
        });
        if (r.status === 429 && r.json.code === 'RATE_LIMITED') {
          hitRateLimit = true;
          break;
        }
      }
      assert.equal(hitRateLimit, true, 'Rate limiter MUST trigger 429 even when x-ask-ai-session is spoofed');

      // 5i. H7: Concurrent clean rejected with 429 BUSY while chat is active; telemetry preserves settings; factory clears everything and removes ngx-ai.key!
      slowDelayMs = 120;
      const [activeChatRes, cleanDuringChatRes] = await Promise.all([
        invokeAskAiHttp(mod, {
          method: 'POST',
          route: '/chat',
          remoteAddress: '10.99.0.3',
          body: { question: 'Show Boiler House status' },
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 20));
          return invokeAskAiHttp(mod, {
            method: 'POST',
            route: '/clean',
            body: { mode: 'telemetry', confirm: true },
          });
        })(),
      ]);
      slowDelayMs = 0;
      assert.equal(activeChatRes.status, 200);
      assert.equal(cleanDuringChatRes.status, 429);
      assert.equal(cleanDuringChatRes.json.code, 'BUSY');

      const badClean = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/clean',
        body: { mode: 'telemetry', confirm: false },
      });
      assert.equal(badClean.status, 400);

      const telemetryClean = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/clean',
        body: { mode: 'telemetry', confirm: true },
      });
      assert.equal(telemetryClean.status, 200);
      assert.equal(telemetryClean.json.cleared.settings, 0);
      assert.ok(existsSync(mod.ports.secretPort.keyFilePath));

      const factoryClean = await invokeAskAiHttp(mod, {
        method: 'POST',
        route: '/clean',
        body: { mode: 'factory', confirm: true },
      });
      assert.equal(factoryClean.status, 200);
      assert.equal(factoryClean.json.cleared.settings, 1);
      assert.equal(factoryClean.json.cleared.tagKnowledge, 1);
      assert.equal(factoryClean.json.cleared.secretKeyRemoved, true);
      assert.equal(existsSync(mod.ports.secretPort.keyFilePath), false);

      // 5j. L1 + L3: AuditPort + PG event_log immutable audit trail check (preserves promptTokens, audits denied chat, ZERO secrets!)
      await runtime.auditWriter.flush();
      const pgEvents = await runtime.repos.events.queryEvents({
        projectId,
        moduleKey: 'mod_ngx_ai',
        limit: 200,
      });
      const actions = new Set(pgEvents.map((e) => e.action));
      for (const requiredAction of [
        'ASK_AI_SETTINGS_SAVED',
        'ASK_AI_CONNECTION_TESTED',
        'ASK_AI_KNOWLEDGE_SAVED',
        'ASK_AI_CHAT_QUERY',
        'ASK_AI_CHAT_DENIED',
        'ASK_AI_WRITE_REFUSED',
        'ASK_AI_RUNTIME_CLEANED',
      ]) {
        assert.ok(actions.has(requiredAction), `Expected "${requiredAction}" in PG event_log`);
      }

      const pgChatEvt = pgEvents.find((e) => e.action === 'ASK_AI_CHAT_QUERY');
      assert.ok(
        pgChatEvt?.after_json?.promptTokens > 0 && pgChatEvt?.after_json?.completionTokens > 0,
        'L1: promptTokens & completionTokens MUST be preserved in PG event_log audit metadata!',
      );

      const serializedAudit = JSON.stringify({ auditEvents, pgEvents });
      assert.ok(!serializedAudit.includes(secretApiKey), 'Audit trail MUST NEVER contain plaintext API key');

      await mod.stop();
      console.log('5. Live PG16 109-tag / 12-device / ISA-95 full Ask AI E2E suite (ALL C1-C4, H1-H7, M1-M7, L1-L4): PASS');
    } finally {
      await runtime.shutdown();
      rmSync(tmpPrivateDir, { recursive: true, force: true });
    }
  });
}

async function main() {
  console.log('=== Phase 2 Enterprise Ask AI Module Verification Suite ===');
  verifyStaticLayerPurity();
  verifyDomainAndPolicy();
  await verifyModelHttpAdapter();
  await verifySqliteFallbackAdapter();

  if (SKIP_PG) {
    console.log('5. Live PG16 E2E suite: SKIPPED (--skip-pg)');
  } else {
    await verifyLivePg16Plant();
  }

  console.log('=== ALL ASK AI MODULE CHECKS PASSED ===');
}

main().catch((err) => {
  console.error('Ask AI verification failed:', err);
  process.exitCode = 1;
});
