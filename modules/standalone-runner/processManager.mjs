// Process & Staging Manager for Standalone SCADA Runtime Runner.
// Enforces single active standalone instance, serialized lifecycle lock,
// strict staging directory boundary, clean minimal child env (in-memory only, zero .env on disk),
// Windows/POSIX process-tree cleanup, abortable launch, and HTTP readiness probe.

import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, symlinkSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

import { extractZipBuffer } from '../_core/zipBuilder.mjs';
import {
  isForbiddenEnvKey,
  redactSecretsFromLogs,
  sanitizeProjectDirName,
} from './domain.mjs';

const execFileAsync = promisify(execFile);

const MAX_LOG_RING_BYTES = 8192;
const GRACEFUL_KILL_WAIT_MS = 2500;
const FORCE_KILL_WAIT_MS = 3000;
const HEALTH_POLL_INTERVAL_MS = 200;
const HEALTH_TIMEOUT_MS = 30000;
const HEALTH_REQUEST_TIMEOUT_MS = 1500;
const RM_RETRY_ATTEMPTS = 5;
const RM_RETRY_DELAY_MS = 150;

const WIN_TASKKILL_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'taskkill.exe',
);

/**
 * Strict whitelist of OS/runtime environment variables passed to spawned standalone child.
 * NEVER spreads full parent `process.env` (prevents leaking Builder secrets or NODE_OPTIONS).
 */
const ALLOWED_PARENT_ENV_KEYS = Object.freeze([
  'SystemRoot',
  'SYSTEMROOT',
  'ComSpec',
  'COMSPEC',
  'WINDIR',
  'PATH',
  'Path',
  'LOCALAPPDATA',
  'APPDATA',
  'USERPROFILE',
  'HOME',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'NODE_ENV',
]);

const ALLOWED_PARENT_ENV_UPPER = new Set(
  ALLOWED_PARENT_ENV_KEYS.map((k) => k.toUpperCase()),
);

function createProcessError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function drainNoop() {}

function sleep(ms, signal = null) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function appendRingBuffer(current, chunk, envMap) {
  const redacted = redactSecretsFromLogs(String(chunk ?? ''), envMap);
  const combined = current + redacted;
  if (Buffer.byteLength(combined, 'utf8') <= MAX_LOG_RING_BYTES) {
    return combined;
  }
  const buf = Buffer.from(combined, 'utf8');
  return buf.subarray(Math.max(0, buf.length - MAX_LOG_RING_BYTES)).toString('utf8');
}

function isChildAlive(child) {
  if (!child) return false;
  return child.exitCode === null && child.signalCode === null && !child.killed;
}

function waitForChildExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('close', onExit);
      resolve(exited);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();
    child.once('exit', onExit);
    child.once('close', onExit);
  });
}

function killChildTreeSync(child) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  const validPid = Number.isInteger(pid) && pid > 0;

  if (process.platform === 'win32') {
    if (validPid) {
      try {
        spawnSync(WIN_TASKKILL_EXE, ['/PID', String(pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          timeout: 3000,
          stdio: 'ignore',
        });
      } catch {
        // Ignore taskkill errors during emergency exit
      }
    }
    try { child.kill('SIGKILL'); } catch {}
    return;
  }

  if (validPid) {
    try { process.kill(-pid, 'SIGKILL'); } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}

async function terminateChildProcess(child) {
  if (!child) return;
  const pid = child.pid;
  const validPid = Number.isInteger(pid) && pid > 0;

  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform === 'win32') {
    // On Windows, ALWAYS run taskkill.exe /PID <pid> /T /F so grandchildren (e.g. ethercat-worker.exe)
    // are terminated with the parent instead of orphaned.
    if (validPid) {
      try {
        await execFileAsync(WIN_TASKKILL_EXE, ['/PID', String(pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          timeout: 4000,
        });
      } catch {
        // Ignore if process already exited before taskkill ran.
      }
    }
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
    await waitForChildExit(child, FORCE_KILL_WAIT_MS);
    return;
  }

  // Non-Windows: child was spawned with detached: true, so signal the entire process group (-pid)
  if (validPid) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  } else {
    try { child.kill('SIGTERM'); } catch {}
  }

  const exitedGracefully = await waitForChildExit(child, GRACEFUL_KILL_WAIT_MS);
  if (exitedGracefully) return;

  if (validPid) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch {}
    }
  } else {
    try { child.kill('SIGKILL'); } catch {}
  }

  await waitForChildExit(child, FORCE_KILL_WAIT_MS);
}

async function removePathWithRetries(targetPath) {
  let lastErr = null;
  for (let attempt = 1; attempt <= RM_RETRY_ATTEMPTS; attempt += 1) {
    if (!existsSync(targetPath)) return;
    try {
      await rm(targetPath, { recursive: true, force: true });
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < RM_RETRY_ATTEMPTS) {
        await sleep(RM_RETRY_DELAY_MS);
      }
    }
  }
  if (lastErr && existsSync(targetPath)) {
    throw createProcessError(
      'STAGING_CLEANUP_FAILED',
      `Failed to clean standalone staging path before launch: ${lastErr.message}`,
    );
  }
}

/**
 * Clean old runtime code/bundle artifacts from `stageDir` while preserving ONLY
 * `data/runtime.sqlite*`, `data/ask-ai.sqlite*`, `data/private/`, and `data/opcua/`.
 */
async function cleanStageDirPreservingRuntimeDb(stageDir) {
  if (!existsSync(stageDir)) return;

  const topEntries = await readdir(stageDir);
  for (const name of topEntries) {
    if (name === 'data') continue;
    await removePathWithRetries(path.join(stageDir, name));
  }

  const dataDirPath = path.join(stageDir, 'data');
  if (existsSync(dataDirPath)) {
    const dataEntries = await readdir(dataDirPath);
    for (const name of dataEntries) {
      const keep =
        name === 'private' ||
        name === 'opcua' ||
        name === 'runtime.sqlite' ||
        name.startsWith('runtime.sqlite-') ||
        name === 'ask-ai.sqlite' ||
        name.startsWith('ask-ai.sqlite-');
      if (keep) continue;
      await removePathWithRetries(path.join(dataDirPath, name));
    }
  }
}

function isPathInside(childPath, parentDir) {
  const absChild = path.resolve(childPath);
  const absParent = path.resolve(parentDir);
  const prefix = absParent.endsWith(path.sep) ? absParent : absParent + path.sep;
  if (process.platform === 'win32') {
    const lcChild = absChild.toLowerCase();
    const lcParent = absParent.toLowerCase();
    const lcPrefix = prefix.toLowerCase();
    return lcChild === lcParent || lcChild.startsWith(lcPrefix);
  }
  return absChild === absParent || absChild.startsWith(prefix);
}

function ensureStagingNodeModulesLink({ stagingRoot, stageDir, rootDir }) {
  if (!rootDir || typeof rootDir !== 'string') return;
  const absRoot = path.resolve(rootDir);
  if (isPathInside(stageDir, absRoot)) return;

  const rootNodeModules = path.join(absRoot, 'node_modules');
  if (!existsSync(rootNodeModules)) return;

  const linkPath = path.join(stagingRoot, 'node_modules');
  try {
    lstatSync(linkPath);
    return; // Already exists (link or directory)
  } catch (err) {
    if (!err || err.code !== 'ENOENT') return;
  }

  try {
    symlinkSync(
      rootNodeModules,
      linkPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch {
    // Best-effort link; standalone runtime uses Node built-ins primarily.
  }
}

/**
 * Probe whether a TCP port is currently available on the target host.
 *
 * @param {string} host
 * @param {number} port
 * @returns {Promise<{ available: boolean, code?: string, message?: string }>}
 */
export function checkPortAvailable(host, port) {
  return new Promise((resolve) => {
    const bindHost = host === '0.0.0.0'
      ? '0.0.0.0'
      : host === '::1'
        ? '::1'
        : host === 'localhost' || !host
          ? '127.0.0.1'
          : host;

    const probe = net.createServer();
    probe.unref?.();

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { probe.close(); } catch {}
      resolve(result);
    };

    probe.once('error', (err) => {
      finish({
        available: false,
        code: err?.code || 'BIND_ERROR',
        message: err?.message || 'Port binding failed.',
      });
    });

    probe.once('listening', () => {
      probe.close(() => finish({ available: true }));
    });

    try {
      probe.listen({ port, host: bindHost, exclusive: true });
    } catch (err) {
      finish({
        available: false,
        code: err?.code || 'BIND_ERROR',
        message: err?.message || 'Port binding failed.',
      });
    }
  });
}

/**
 * Build a minimal, hardened child environment strictly in memory (zero plaintext `.env` on disk).
 * Order of precedence (highest wins):
 *   1. Forcibly pinned TEMP/TMP/TMPDIR, PORT, HOST, NGX_DATA_DIR, DATA_DIR
 *   2. Whitelisted parent OS vars
 *   3. Validated user env (excluding forbidden keys & parent OS keys)
 *
 * @param {{ env: Record<string, string>, port: number, host: string, stageDir: string }} opts
 */
export function buildMinimalChildEnv({ env, port, host, stageDir }) {
  const isolatedTmpDir = path.join(stageDir, 'tmp');
  const isolatedDataDir = path.join(stageDir, 'data');
  mkdirSync(isolatedTmpDir, { recursive: true });

  const childEnv = Object.create(null);

  // 1. Apply validated user env FIRST (skipping forbidden keys and whitelisted parent OS keys)
  for (const [key, val] of Object.entries(env || {})) {
    const upper = String(key || '').toUpperCase();
    if (!upper || isForbiddenEnvKey(key) || ALLOWED_PARENT_ENV_UPPER.has(upper)) {
      continue;
    }
    childEnv[key] = val === null || val === undefined ? '' : String(val);
  }

  // 2. Apply whitelisted parent OS vars (overriding any colliding user key)
  for (const key of ALLOWED_PARENT_ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(process.env, key) && process.env[key] !== undefined) {
      childEnv[key] = String(process.env[key]);
    }
  }

  // 3. Forcibly pin isolated temp directory and critical runtime coordinates
  childEnv.TEMP = isolatedTmpDir;
  childEnv.TMP = isolatedTmpDir;
  childEnv.TMPDIR = isolatedTmpDir;
  childEnv.PORT = String(port);
  childEnv.HOST = String(host);
  childEnv.NGX_DATA_DIR = isolatedDataDir;
  childEnv.DATA_DIR = isolatedDataDir;

  return childEnv;
}

/**
 * Create the Standalone Runner Process & Staging Manager.
 *
 * @param {{ dataDir: string, rootDir?: string | null }} options
 */
export function createStandaloneProcessManager({ dataDir, rootDir = null } = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createStandaloneProcessManager requires dataDir.');
  }

  const stagingRoot = path.resolve(dataDir, 'standalone-runs');
  const stagingRootPrefix = stagingRoot.endsWith(path.sep) ? stagingRoot : stagingRoot + path.sep;

  let lockTail = Promise.resolve();
  let active = null;
  let launchingChild = null;
  let activeLaunchAbort = null;

  const onProcessExit = () => {
    if (active?.child) {
      killChildTreeSync(active.child);
    }
    if (launchingChild && launchingChild !== active?.child) {
      killChildTreeSync(launchingChild);
    }
  };
  process.once('exit', onProcessExit);

  function withLock(fn) {
    const run = lockTail.then(fn, fn);
    lockTail = run.then(() => undefined, () => undefined);
    return run;
  }

  function resolveSafeStageDir(projectId) {
    const safeName = sanitizeProjectDirName(projectId);
    const stageDir = path.resolve(stagingRoot, safeName);
    const normRoot = process.platform === 'win32' ? stagingRootPrefix.toLowerCase() : stagingRootPrefix;
    const normTarget = process.platform === 'win32' ? stageDir.toLowerCase() : stageDir;
    if (!normTarget.startsWith(normRoot)) {
      throw createProcessError('INVALID_STAGE_DIR', 'Unsafe staging directory path rejected.');
    }
    return stageDir;
  }

  function buildStatusSnapshot(entry) {
    if (!entry || !isChildAlive(entry.child)) {
      return {
        running: false,
        projectId: null,
        projectName: null,
        pid: null,
        port: null,
        host: null,
        url: null,
        startedAt: null,
      };
    }
    return {
      running: true,
      projectId: entry.projectId,
      projectName: entry.projectName,
      pid: entry.pid,
      port: entry.port,
      host: entry.host,
      url: entry.url,
      startedAt: entry.startedAt,
    };
  }

  async function stopActiveInternal() {
    if (!active) {
      return { stopped: false, previousProjectId: null };
    }
    const prev = active;
    active = null;
    await terminateChildProcess(prev.child);
    return { stopped: true, previousProjectId: prev.projectId };
  }

  async function stopActive() {
    // Interrupt any in-flight launch immediately so POST /stop never waits up to 30s behind health polling
    const abortedInFlight = Boolean(activeLaunchAbort && !activeLaunchAbort.signal.aborted);
    if (activeLaunchAbort) {
      activeLaunchAbort.abort();
    }

    return withLock(async () => {
      const res = await stopActiveInternal();
      return {
        stopped: res.stopped || abortedInFlight,
        previousProjectId: res.previousProjectId,
        status: buildStatusSnapshot(active),
      };
    });
  }

  async function launch({
    projectId,
    projectName,
    zipBuffer,
    env,
    port,
    host,
    openHost,
    resetRuntimeDb = true,
  }) {
    const abortController = new AbortController();
    const { signal } = abortController;

    return withLock(async () => {
      activeLaunchAbort = abortController;
      let child = null;

      try {
        // 1. Stop any previously running standalone instance first
        await stopActiveInternal();
        if (signal.aborted) {
          throw createProcessError('LAUNCH_ABORTED', 'Standalone runtime launch was aborted before startup.');
        }

        // 2. Fail fast if target port is already occupied by an external process
        const portCheck = await checkPortAvailable(host, port);
        if (signal.aborted) {
          throw createProcessError('LAUNCH_ABORTED', 'Standalone runtime launch was aborted.');
        }
        if (!portCheck.available) {
          if (portCheck.code === 'EADDRINUSE') {
            throw createProcessError(
              'PORT_IN_USE',
              `Port ${port} is already in use by another process. Pick a different Standalone Port in .env settings.`,
              { port },
            );
          }
          throw createProcessError(
            portCheck.code || 'BIND_ERROR',
            `Cannot bind standalone runtime to ${host}:${port} (${portCheck.code || 'BIND_ERROR'}).`,
            { port, host },
          );
        }

        // 3. Stage extracted runtime files into isolated data/standalone-runs/<safeDir>
        mkdirSync(stagingRoot, { recursive: true });
        const stageDir = resolveSafeStageDir(projectId);
        ensureStagingNodeModulesLink({ stagingRoot, stageDir, rootDir });

        if (resetRuntimeDb !== false) {
          await removePathWithRetries(stageDir);
        } else {
          await cleanStageDirPreservingRuntimeDb(stageDir);
        }
        if (signal.aborted) {
          throw createProcessError('LAUNCH_ABORTED', 'Standalone runtime launch was aborted during staging.');
        }

        mkdirSync(stageDir, { recursive: true });
        extractZipBuffer(zipBuffer, stageDir);

        // Remove any stale plaintext .env from disk (secrets are passed strictly in-memory via childEnv)
        await removePathWithRetries(path.join(stageDir, '.env'));

        const entryScript = path.join(stageDir, 'server', 'runtime-server.mjs');
        if (!existsSync(entryScript)) {
          throw createProcessError(
            'MISSING_RUNTIME_ENTRYPOINT',
            'Exported standalone package is missing server/runtime-server.mjs.',
          );
        }

        // 4. Build clean minimal child environment strictly in memory (zero plaintext .env on disk)
        const childEnv = buildMinimalChildEnv({ env, port, host, stageDir });

        // 5. Spawn isolated Node.js child process (shell: false, windowsHide: true, detached on POSIX)
        child = spawn(process.execPath, ['server/runtime-server.mjs'], {
          cwd: stageDir,
          env: childEnv,
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        launchingChild = child;

        let stdoutRing = '';
        let stderrRing = '';
        let exitedPrematurely = false;
        let promotedToActive = false;
        let exitInfo = { code: null, signal: null };
        let spawnError = null;

        const onStdout = (chunk) => {
          stdoutRing = appendRingBuffer(stdoutRing, chunk, env);
        };
        const onStderr = (chunk) => {
          stderrRing = appendRingBuffer(stderrRing, chunk, env);
        };

        child.stdout?.on('data', onStdout);
        child.stderr?.on('data', onStderr);

        child.once('error', (err) => {
          spawnError = err;
          exitedPrematurely = true;
        });

        // Single authoritative exit listener handles both premature exit and post-promotion cleanup
        child.once('exit', (code, sig) => {
          exitInfo = { code, signal: sig };
          if (!promotedToActive) {
            exitedPrematurely = true;
          }
          if (launchingChild === child) {
            launchingChild = null;
          }
          if (active && active.child === child) {
            active = null;
          }
        });

        // 6. Poll http://${openHost}:${port}/api/health until ready, aborted, exited, or timeout
        const healthUrl = `http://${openHost}:${port}/api/health`;
        const deadline = Date.now() + HEALTH_TIMEOUT_MS;
        let ready = false;
        let lastProbeReason = 'No response from standalone health endpoint.';

        while (Date.now() < deadline) {
          if (exitedPrematurely || spawnError || signal.aborted) {
            break;
          }
          try {
            const reqSignal = typeof AbortSignal.any === 'function'
              ? AbortSignal.any([AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS), signal])
              : AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS);
            const res = await fetch(healthUrl, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: reqSignal,
            });
            if (res.status === 200) {
              const payload = await res.json().catch(() => null);
              if (payload && payload.ok === true && payload.mode === 'standalone' && payload.projectId === projectId) {
                ready = true;
                break;
              }
              lastProbeReason = `Unexpected health payload (mode=${payload?.mode}, projectId=${payload?.projectId}).`;
            } else {
              lastProbeReason = `Health endpoint returned HTTP ${res.status}.`;
            }
          } catch (err) {
            if (signal.aborted) break;
            lastProbeReason = err?.message || 'Connection refused while booting.';
          }
          if (exitedPrematurely || spawnError || signal.aborted) {
            break;
          }
          await sleep(HEALTH_POLL_INTERVAL_MS, signal);
        }

        if (signal.aborted) {
          await terminateChildProcess(child);
          throw createProcessError('LAUNCH_ABORTED', 'Standalone runtime launch was aborted by stop request.');
        }

        if (!ready || exitedPrematurely || !isChildAlive(child)) {
          await terminateChildProcess(child);
          const redactedLogs = redactSecretsFromLogs(
            (stderrRing || stdoutRing || '').trim(),
            env,
          ).slice(-2000);

          if (!spawnError && /EADDRINUSE|address already in use/i.test(stderrRing)) {
            throw createProcessError(
              'PORT_IN_USE',
              `Port ${port} is already in use by another process. Pick a different Standalone Port in .env settings.`,
              { port, logs: redactedLogs },
            );
          }

          const reason = spawnError
            ? `Spawn failed: ${spawnError.message}`
            : exitedPrematurely
              ? `Standalone runtime exited prematurely (code=${exitInfo.code}, signal=${exitInfo.signal}).`
              : `Standalone runtime did not become healthy within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s (${lastProbeReason}).`;

          throw createProcessError('STANDALONE_BOOT_FAILED', reason, {
            logs: redactedLogs,
          });
        }

        // Detach boot-ring listeners and attach no-op drainers so pipes never block or retain memory
        child.stdout?.off('data', onStdout);
        child.stderr?.off('data', onStderr);
        child.stdout?.on('data', drainNoop);
        child.stderr?.on('data', drainNoop);
        stdoutRing = '';
        stderrRing = '';

        const startedAt = new Date().toISOString();
        const url = `http://${openHost}:${port}/`;
        const record = {
          child,
          pid: child.pid,
          projectId,
          projectName: String(projectName || projectId),
          port,
          host,
          openHost,
          url,
          startedAt,
        };
        promotedToActive = true;
        active = record;
        launchingChild = null;

        return buildStatusSnapshot(record);
      } finally {
        if (launchingChild === child) {
          launchingChild = null;
        }
        if (activeLaunchAbort === abortController) {
          activeLaunchAbort = null;
        }
      }
    });
  }

  function getStatus() {
    return buildStatusSnapshot(active);
  }

  async function close() {
    process.off('exit', onProcessExit);
    await stopActive();
  }

  return {
    launch,
    stopActive,
    getStatus,
    close,
  };
}
