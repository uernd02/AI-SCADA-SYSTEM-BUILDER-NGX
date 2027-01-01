// Application Service for Standalone SCADA Runtime Runner.
// Coordinates domain validation, encrypted repository persistence, write-only secret preservation,
// runnable ZIP export, isolated child process management, and IEC 62443 audit logging.

import { createHttpError } from '../_core/httpUtils.mjs';
import {
  buildDefaultEnvMap,
  buildEnvFieldSchemaForProject,
  buildSuggestedPgDatabase,
  isSecretEnvKey,
  stripSecretsForClient,
  validateAndNormalizeEnv,
} from './domain.mjs';
import { createStandaloneRunnerRepository } from './repository.mjs';
import { createStandaloneProcessManager } from './processManager.mjs';

function normalizeProjectId(projectId) {
  const pid = String(projectId || '').trim();
  if (!pid) {
    throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
  }
  return pid;
}

function translateProcessError(err) {
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
    return err;
  }
  const code = typeof err?.code === 'string' && err.code ? err.code : 'STANDALONE_BOOT_FAILED';
  let status = 500;
  if (code === 'PORT_IN_USE' || code === 'LAUNCH_ABORTED') {
    status = 409;
  } else if (
    code === 'INVALID_STAGE_DIR' ||
    code === 'BIND_ERROR' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'EACCES'
  ) {
    status = 400;
  }
  const extra = { code };
  if (typeof err?.logs === 'string' && err.logs.length > 0) {
    extra.logs = err.logs;
    extra.recentLogs = err.logs;
  }
  if (Number.isInteger(err?.port)) extra.port = err.port;
  if (typeof err?.host === 'string' && err.host) extra.host = err.host;
  return createHttpError(status, String(err?.message || 'Standalone runtime error.'), extra);
}

/**
 * Create the Standalone Runner application service.
 *
 * @param {{
 *   dataDir: string,
 *   rootDir?: string | null,
 *   builderPort?: number,
 *   forbiddenPgDatabases?: string[],
 *   getProjectMeta: (projectId: string) => any,
 *   exportRunnableZip: (opts: { projectId: string, exportMode?: string, includeCatalog?: boolean, skipArchive?: boolean }) => Promise<any>,
 *   onAudit?: ((action: string, detail: string) => void) | null,
 * }} deps
 */
export function createStandaloneRunnerService({
  dataDir,
  rootDir = null,
  builderPort = 4700,
  forbiddenPgDatabases = [],
  getProjectMeta,
  exportRunnableZip,
  onAudit = null,
} = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    throw new Error('createStandaloneRunnerService requires dataDir.');
  }
  if (typeof getProjectMeta !== 'function') {
    throw new Error('createStandaloneRunnerService requires getProjectMeta().');
  }
  if (typeof exportRunnableZip !== 'function') {
    throw new Error('createStandaloneRunnerService requires exportRunnableZip().');
  }

  const repository = createStandaloneRunnerRepository({ dataDir });
  const processManager = createStandaloneProcessManager({ dataDir, rootDir });
  let launchInFlight = false;

  function emitAudit(action, detail) {
    if (typeof onAudit !== 'function') return;
    try {
      onAudit(action, detail);
    } catch {
      // Never allow host audit handler errors to disrupt standalone runner operations.
    }
  }

  function requireProjectMeta(projectId) {
    const pid = normalizeProjectId(projectId);
    const meta = getProjectMeta(pid);
    if (!meta) {
      throw createHttpError(404, `Project "${pid}" not found.`, { code: 'PROJECT_NOT_FOUND' });
    }
    return {
      id: String(meta.id || pid),
      name: String(meta.name || pid),
    };
  }

  function mergePreservedSecrets(projectId, rawEnv, preserveSecrets) {
    if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) {
      return rawEnv;
    }
    const merged = { ...rawEnv };
    if (!Array.isArray(preserveSecrets) || preserveSecrets.length === 0) {
      return merged;
    }

    let stored = null;
    try {
      stored = repository.getProjectEnv(projectId);
    } catch (err) {
      if (err?.code === 'ENV_DECRYPT_FAILED') {
        emitAudit('STANDALONE_ENV_DECRYPT_FAILED', `project=${projectId} context=preserveSecrets`);
        stored = null;
      } else {
        throw err;
      }
    }

    if (!stored || !stored.env || typeof stored.env !== 'object') {
      return merged;
    }

    for (const rawKey of preserveSecrets) {
      const key = String(rawKey || '').trim();
      if (!key || !isSecretEnvKey(key)) continue;
      const incoming = merged[key];
      const incomingEmpty = incoming === undefined || incoming === null || String(incoming) === '';
      const storedVal = stored.env[key];
      if (incomingEmpty && typeof storedVal === 'string' && storedVal.length > 0) {
        merged[key] = storedVal;
      }
    }
    return merged;
  }

  function getEnvConfig(projectId) {
    const project = requireProjectMeta(projectId);
    const defaults = buildDefaultEnvMap(project.id, { builderPort });
    let stored = null;
    let decryptionError = false;

    try {
      stored = repository.getProjectEnv(project.id);
    } catch (err) {
      if (err?.code === 'ENV_DECRYPT_FAILED') {
        decryptionError = true;
        stored = null;
        emitAudit('STANDALONE_ENV_DECRYPT_FAILED', `project=${project.id}`);
      } else {
        throw err;
      }
    }

    const mergedEnv = stored ? { ...defaults, ...stored.env } : { ...defaults };
    const { sanitizedEnv, configuredSecrets } = stripSecretsForClient(mergedEnv);
    const status = processManager.getStatus();
    const saved = Boolean(stored);

    return {
      ok: true,
      project: { id: project.id, name: project.name },
      projectId: project.id,
      projectName: project.name,
      saved,
      hasSavedEnv: saved,
      updatedAt: stored?.updatedAt || null,
      updatedBy: stored?.updatedBy || null,
      decryptionError,
      env: sanitizedEnv,
      configuredSecrets,
      defaults,
      suggestedPgDatabase: buildSuggestedPgDatabase(project.id),
      schema: buildEnvFieldSchemaForProject(project.id, { builderPort }),
      builderPort: Number(builderPort),
      status,
    };
  }

  function saveEnvConfig(projectId, rawEnv, actor, { preserveSecrets = [] } = {}) {
    const project = requireProjectMeta(projectId);
    const cleanActor = String(actor || '').trim();
    if (!cleanActor) {
      throw createHttpError(401, 'Authenticated administrator actor is required.', {
        code: 'BUILDER_AUTH_REQUIRED',
      });
    }

    const mergedEnv = mergePreservedSecrets(project.id, rawEnv, preserveSecrets);
    const validation = validateAndNormalizeEnv(mergedEnv, {
      projectId: project.id,
      builderPort,
      forbiddenPgDatabases,
    });
    if (!validation.ok) {
      const firstMsg = validation.errors[0]?.message || 'Invalid environment configuration.';
      throw createHttpError(400, firstMsg, {
        code: 'INVALID_ENV_CONFIG',
        errors: validation.errors,
      });
    }

    const saved = repository.saveProjectEnv(project.id, validation.env, cleanActor);
    emitAudit(
      'STANDALONE_ENV_SAVE',
      `project=${project.id} port=${validation.port} host=${validation.host} actor=${saved.updatedBy} keys=${Object.keys(validation.env).length}`,
    );

    const { sanitizedEnv, configuredSecrets } = stripSecretsForClient(validation.env);

    return {
      ok: true,
      project: { id: project.id, name: project.name },
      projectId: project.id,
      projectName: project.name,
      env: sanitizedEnv,
      configuredSecrets,
      port: validation.port,
      host: validation.host,
      openHost: validation.openHost,
      updatedAt: saved.updatedAt,
      updatedBy: saved.updatedBy,
    };
  }

  async function saveAndRun({
    projectId,
    env = null,
    preserveSecrets = [],
    resetRuntimeDb = true,
    actor,
  } = {}) {
    if (launchInFlight) {
      throw createHttpError(
        409,
        'A standalone runtime launch is already in progress. Wait for completion or stop it first.',
        { code: 'LAUNCH_IN_PROGRESS' },
      );
    }

    launchInFlight = true;
    try {
      const project = requireProjectMeta(projectId);
      const cleanActor = String(actor || '').trim();
      if (!cleanActor) {
        throw createHttpError(401, 'Authenticated administrator actor is required.', {
          code: 'BUILDER_AUTH_REQUIRED',
        });
      }

      let candidateEnv;
      if (env !== null && env !== undefined) {
        candidateEnv = mergePreservedSecrets(project.id, env, preserveSecrets);
      } else {
        let stored = null;
        try {
          stored = repository.getProjectEnv(project.id);
        } catch (err) {
          if (err?.code === 'ENV_DECRYPT_FAILED') {
            emitAudit('STANDALONE_ENV_DECRYPT_FAILED', `project=${project.id} context=run`);
            throw createHttpError(
              400,
              'Saved standalone environment could not be decrypted. Open .env settings and save new values before launching.',
              { code: 'ENV_DECRYPT_FAILED' },
            );
          }
          throw err;
        }
        candidateEnv = stored ? stored.env : buildDefaultEnvMap(project.id, { builderPort });
      }

      const validation = validateAndNormalizeEnv(candidateEnv, {
        projectId: project.id,
        builderPort,
        forbiddenPgDatabases,
      });
      if (!validation.ok) {
        const firstMsg = validation.errors[0]?.message || 'Invalid environment configuration.';
        throw createHttpError(400, firstMsg, {
          code: 'INVALID_ENV_CONFIG',
          errors: validation.errors,
        });
      }

      // Persist validated env before launching so future runs & edits remain in sync
      repository.saveProjectEnv(project.id, validation.env, cleanActor);

      let exported;
      try {
        exported = await exportRunnableZip({
          projectId: project.id,
          exportMode: 'standard',
          includeCatalog: true,
          skipArchive: true,
        });
      } catch (err) {
        emitAudit(
          'STANDALONE_RUN_EXPORT_FAILED',
          `project=${project.id} actor=${cleanActor} error=${String(err?.message || err).slice(0, 200)}`,
        );
        if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
          throw err;
        }
        throw createHttpError(500, `Failed to export runnable project package: ${err?.message || err}`, {
          code: 'EXPORT_FAILED',
        });
      }

      if (!exported || !exported.zipBuffer) {
        throw createHttpError(500, 'Runnable ZIP exporter did not return a valid ZIP buffer.', {
          code: 'EXPORT_EMPTY',
        });
      }

      try {
        const status = await processManager.launch({
          projectId: project.id,
          projectName: project.name,
          zipBuffer: exported.zipBuffer,
          env: validation.env,
          port: validation.port,
          host: validation.host,
          openHost: validation.openHost,
          resetRuntimeDb: resetRuntimeDb !== false,
        });

        emitAudit(
          'STANDALONE_RUN_STARTED',
          `project=${project.id} pid=${status.pid} port=${status.port} host=${status.host} resetDb=${resetRuntimeDb !== false} actor=${cleanActor}`,
        );

        return {
          ok: true,
          projectId: project.id,
          projectName: project.name,
          status,
          url: status.url,
          port: status.port,
          host: status.host,
          pid: status.pid,
          startedAt: status.startedAt,
        };
      } catch (err) {
        const httpErr = translateProcessError(err);
        emitAudit(
          'STANDALONE_RUN_FAILED',
          `project=${project.id} port=${validation.port} host=${validation.host} actor=${cleanActor} code=${httpErr?.code || 'ERR'}`,
        );
        throw httpErr;
      }
    } finally {
      launchInFlight = false;
    }
  }

  async function stop({ actor } = {}) {
    const cleanActor = String(actor || '').trim();
    if (!cleanActor) {
      throw createHttpError(401, 'Authenticated administrator actor is required.', {
        code: 'BUILDER_AUTH_REQUIRED',
      });
    }
    const result = await processManager.stopActive();
    emitAudit(
      'STANDALONE_RUN_STOPPED',
      `stopped=${result.stopped} previousProject=${result.previousProjectId || 'none'} actor=${cleanActor}`,
    );
    return {
      ok: true,
      stopped: result.stopped,
      previousProjectId: result.previousProjectId,
      status: result.status,
    };
  }

  function getStatus() {
    return processManager.getStatus();
  }

  async function close() {
    await processManager.close();
    repository.close();
  }

  return {
    getEnvConfig,
    saveEnvConfig,
    saveAndRun,
    stop,
    getStatus,
    close,
  };
}
