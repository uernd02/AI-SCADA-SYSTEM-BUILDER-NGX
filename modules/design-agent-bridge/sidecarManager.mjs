// Lifecycle Manager for the Python Design Builder AI Sidecar (`services/design-agent`).
// - Cleanly probes `/health` with strict 64KB body cap
// - Serializes concurrent `start()` calls via a single in-flight `startPromise`
// - Spawns `.venv\Scripts\python.exe main.py` (Windows) or `.venv/bin/python main.py` (POSIX)
//   with an explicit allowlisted environment (never dumps raw `process.env`)
// - Kills spawned child on `SIDECAR_HEALTH_TIMEOUT` and guarantees graceful shutdown on exit
//   without swallowing default `SIGINT`/`SIGTERM` termination

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const MAX_HEALTH_BODY_BYTES = 64 * 1024; // 64 KiB

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /AIza[A-Za-z0-9_-]{12,}/g,
  /gsk_[A-Za-z0-9_-]{12,}/g,
  /AQ\.[A-Za-z0-9_.-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /x-design-agent-bridge-token\s*[:=]\s*["']?[^\s"',;}{]+/gi,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;}{]+/gi,
];

const EXPLICIT_ALLOWED_ENV_KEYS = Object.freeze(
  new Set([
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'ComSpec',
    'COMSPEC',
    'WINDIR',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'LANG',
    'LC_ALL',
    'PYTHONUTF8',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'REQUESTS_CA_BUNDLE',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'GEMINI_API_KEY',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
    'DEEPSEEK_API_KEY',
  ])
);

const ALLOWED_ENV_PREFIXES = Object.freeze(['DESIGN_AGENT_', 'OLLAMA_']);

function redactLogText(text, explicitSecret = '') {
  let out = String(text ?? '');
  if (explicitSecret && explicitSecret.length >= 6) {
    out = out.split(explicitSecret).join('[REDACTED]');
  }
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

/**
 * Build a minimal, explicitly allowlisted environment object for the Python sidecar
 * so unrelated host secrets/credentials in `process.env` are never leaked.
 */
export function buildAllowlistedSidecarEnv(
  sourceEnv = process.env,
  { host, agentPort, mergePort, bridgeToken } = {}
) {
  const out = {};
  for (const [key, val] of Object.entries(sourceEnv || {})) {
    if (val === undefined) continue;
    if (
      EXPLICIT_ALLOWED_ENV_KEYS.has(key) ||
      ALLOWED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      out[key] = val;
    }
  }
  out.PYTHONUNBUFFERED = '1';
  if (host) out.DESIGN_AGENT_HOST = String(host);
  if (agentPort) out.DESIGN_AGENT_PORT = String(agentPort);
  if (mergePort) out.MERGE_SCADA_URL = `http://127.0.0.1:${mergePort}`;
  if (bridgeToken) out.DESIGN_AGENT_BRIDGE_TOKEN = String(bridgeToken);
  return out;
}

function resolvePythonExecutable(serviceDir) {
  const candidates = process.platform === 'win32'
    ? [
        path.join(serviceDir, '.venv', 'Scripts', 'python.exe'),
        path.join(serviceDir, '.venv', 'bin', 'python'),
      ]
    : [
        path.join(serviceDir, '.venv', 'bin', 'python'),
        path.join(serviceDir, '.venv', 'Scripts', 'python.exe'),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function probeHealthUrl(healthUrl, timeoutMs = 2000, explicitSecret = '') {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let parsed;
    try {
      parsed = new URL(healthUrl);
    } catch (err) {
      done({ ok: false, status: 0, error: `Invalid health URL: ${err?.message || err}` });
      return;
    }

    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > MAX_HEALTH_BODY_BYTES) {
            res.destroy();
            done({
              ok: false,
              status: res.statusCode || 0,
              error: `Health response exceeded ${MAX_HEALTH_BODY_BYTES} byte limit.`,
            });
            return;
          }
          chunks.push(buf);
        });

        res.on('end', () => {
          if (settled) return;
          const raw = Buffer.concat(chunks, totalBytes).toString('utf8');
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch {
            data = { raw: redactLogText(raw.slice(0, 200), explicitSecret) };
          }
          const ok = (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300;
          done({ ok, status: res.statusCode || 0, data });
        });

        res.on('error', (err) => {
          done({ ok: false, status: 0, error: redactLogText(err?.message || 'stream error', explicitSecret) });
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Health check timed out after ${timeoutMs}ms`));
    });

    req.on('error', (err) => {
      done({ ok: false, status: 0, error: redactLogText(err?.message || 'unreachable', explicitSecret) });
    });

    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a sidecar lifecycle manager for `services/design-agent`.
 *
 * @param {{
 *   rootDir: string,
 *   agentPort?: number,
 *   mergePort?: number,
 *   bridgeToken?: string,
 *   host?: string,
 *   logger?: Pick<Console, 'log' | 'warn' | 'error'>,
 * }} options
 */
export function createDesignAgentSidecar({
  rootDir,
  agentPort = 8787,
  mergePort = 4700,
  bridgeToken = '',
  host = '127.0.0.1',
  logger = console,
} = {}) {
  const safeRoot = path.resolve(rootDir || process.cwd());
  const serviceDir = path.join(safeRoot, 'services', 'design-agent');
  const entrypoint = path.join(serviceDir, 'main.py');
  const pythonBin = resolvePythonExecutable(serviceDir);
  const safePort = Number.isInteger(Number(agentPort)) && Number(agentPort) > 0 ? Number(agentPort) : 8787;
  const safeMergePort = Number.isInteger(Number(mergePort)) && Number(mergePort) > 0 ? Number(mergePort) : 4700;
  const safeHost = String(host || '127.0.0.1').trim() || '127.0.0.1';
  const safeBridgeToken = String(bridgeToken || '').trim();
  const agentBaseUrl = `http://${safeHost}:${safePort}`;
  const healthUrl = `${agentBaseUrl}/health`;

  let child = null;
  let lastHealth = null;
  let exitHooksAttached = false;
  let stopping = false;
  let startPromise = null;

  async function checkHealth(timeoutMs = 2000) {
    lastHealth = await probeHealthUrl(healthUrl, timeoutMs, safeBridgeToken);
    return lastHealth;
  }

  function killChildTreeSync() {
    if (!child || child.killed) return;
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore best-effort shutdown error
    }
  }

  function handleSignal(sig, exitCode) {
    killChildTreeSync();
    detachExitHooks();
    // MED-6: Never swallow SIGINT/SIGTERM default exit when no other process handler exists
    if (process.listenerCount(sig) === 0) {
      process.exit(exitCode);
    }
  }

  const onSigInt = () => handleSignal('SIGINT', 130);
  const onSigTerm = () => handleSignal('SIGTERM', 143);

  function attachExitHooks() {
    if (exitHooksAttached) return;
    exitHooksAttached = true;
    process.once('exit', killChildTreeSync);
    process.once('SIGINT', onSigInt);
    process.once('SIGTERM', onSigTerm);
  }

  function detachExitHooks() {
    if (!exitHooksAttached) return;
    exitHooksAttached = false;
    process.off('exit', killChildTreeSync);
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
  }

  async function startInternal({ waitForReady = true, timeoutMs = 15_000, pollIntervalMs = 250 } = {}) {
    const existingHealth = await checkHealth(1500);
    if (existingHealth.ok) {
      return {
        ok: true,
        alreadyRunning: true,
        pid: child?.pid ?? null,
        agentBaseUrl,
        health: existingHealth,
      };
    }

    if (child && !child.killed && child.exitCode === null) {
      return {
        ok: true,
        alreadyRunning: true,
        pid: child.pid,
        agentBaseUrl,
        health: existingHealth,
      };
    }

    if (!fs.existsSync(pythonBin)) {
      return {
        ok: false,
        code: 'PYTHON_VENV_MISSING',
        error: `Design Agent Python virtual environment not found at ${pythonBin}.`,
        agentBaseUrl,
      };
    }

    if (!fs.existsSync(entrypoint)) {
      return {
        ok: false,
        code: 'ENTRYPOINT_MISSING',
        error: `Design Agent entrypoint not found at ${entrypoint}.`,
        agentBaseUrl,
      };
    }

    stopping = false;
    // MED-6: Explicit allowlisted env object (never passes raw `{ ...process.env }`)
    const childEnv = buildAllowlistedSidecarEnv(process.env, {
      host: safeHost,
      agentPort: safePort,
      mergePort: safeMergePort,
      bridgeToken: safeBridgeToken,
    });

    const spawned = spawn(pythonBin, ['main.py'], {
      cwd: serviceDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child = spawned;
    attachExitHooks();

    spawned.stdout?.on('data', (chunk) => {
      const msg = redactLogText(chunk.toString('utf8'), safeBridgeToken).trim();
      if (msg) logger?.log?.(`[DESIGN-AGENT] ${msg}`);
    });

    spawned.stderr?.on('data', (chunk) => {
      const msg = redactLogText(chunk.toString('utf8'), safeBridgeToken).trim();
      if (msg) logger?.warn?.(`[DESIGN-AGENT] ${msg}`);
    });

    let earlyExit = null;
    spawned.once('exit', (code, signal) => {
      earlyExit = { code, signal };
      if (child === spawned) {
        child = null;
      }
      if (!stopping) {
        logger?.warn?.(`[DESIGN-AGENT] Sidecar exited (code=${code}, signal=${signal || 'none'}).`);
      }
      detachExitHooks();
    });

    spawned.once('error', (err) => {
      earlyExit = { error: redactLogText(err?.message || String(err), safeBridgeToken) };
      if (child === spawned) {
        child = null;
      }
      detachExitHooks();
    });

    if (!waitForReady) {
      return {
        ok: true,
        started: true,
        pid: spawned.pid,
        agentBaseUrl,
      };
    }

    const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 15_000);
    while (Date.now() < deadline) {
      if (earlyExit) {
        return {
          ok: false,
          code: 'SIDECAR_EXITED_EARLY',
          error: earlyExit.error || `Sidecar exited before becoming healthy (code=${earlyExit.code}).`,
          agentBaseUrl,
        };
      }
      const probe = await checkHealth(1000);
      if (probe.ok) {
        return {
          ok: true,
          started: true,
          pid: spawned.pid,
          agentBaseUrl,
          health: probe,
        };
      }
      await sleep(Math.max(100, Number(pollIntervalMs) || 250));
    }

    // MED-6: Always terminate the spawned child on health timeout to prevent orphan processes
    const timedOutPid = spawned.pid;
    await stop({ timeoutMs: 2000 });
    return {
      ok: false,
      code: 'SIDECAR_HEALTH_TIMEOUT',
      error: `Design Agent sidecar did not pass /health within ${timeoutMs}ms and was terminated.`,
      pid: timedOutPid,
      agentBaseUrl,
    };
  }

  // MED-6: Guard concurrent `start()` calls with a single in-flight `startPromise`
  function start(options = {}) {
    if (startPromise) {
      return startPromise;
    }
    startPromise = startInternal(options).finally(() => {
      startPromise = null;
    });
    return startPromise;
  }

  async function stop({ timeoutMs = 5000 } = {}) {
    stopping = true;
    detachExitHooks();

    const target = child;
    if (!target || target.exitCode !== null || target.killed) {
      child = null;
      return { ok: true, stopped: false, reason: 'not_running' };
    }

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        resolve();
      };

      target.once('exit', done);

      try {
        target.kill('SIGTERM');
      } catch {
        done();
        return;
      }

      const forceTimer = setTimeout(() => {
        try {
          target.kill('SIGKILL');
        } catch {
          // Ignore already exited
        }
        done();
      }, Math.max(250, Number(timeoutMs) || 5000));
    });

    if (child === target) {
      child = null;
    }
    return { ok: true, stopped: true };
  }

  function getStatus() {
    return {
      running: Boolean(child && child.exitCode === null && !child.killed),
      pid: child?.pid ?? null,
      agentBaseUrl,
      healthUrl,
      serviceDir,
      pythonBin,
      entrypoint,
      lastHealth,
    };
  }

  return {
    agentBaseUrl,
    healthUrl,
    checkHealth,
    start,
    stop,
    getStatus,
  };
}
