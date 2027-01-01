// HTTP API Layer for AI Builder Projects, Device Config, Agent Settings, and AI Prompt Creation.
// Strictly follows clean layered architecture: transport -> services/repositories -> SQLite.

import { readJsonRequest } from '../readJsonRequest.mjs';
import { initProjectsDb, closeProjectsDb } from './db/projectsDb.mjs';
import {
  listProjects,
  getProject,
  createProject,
  renameProject,
  updateProject,
  deleteProject,
  listProjectBuilds,
  getProjectTagSummary,
  updateProjectTagLimit,
  getProjectCommunication,
  getSavedAgentSettings,
  saveAgentSettings,
} from './db/projectRepository.mjs';
import { listDeviceConfigs } from './db/deviceConfigRepository.mjs';
import { createProviderManager } from './providers/providerManager.mjs';
import { redactSecrets } from './providers/aiProvider.interface.mjs';
import {
  projectIdFromScope,
  createProjectFromPrompt,
  getProfilePointsForDevice,
  saveProjectDeviceWithTags,
  deleteProjectDevice,
  applyDeviceConfigAndSync,
  syncScopedCommSettings,
} from './services/projectSync.service.mjs';
import {
  getProjectHierarchy,
  createSubScadaUnderMain,
  renameSubScadaUnderMain,
  deleteSubScadaUnderMain,
  assignMainDevicesToSubScadas,
  removeDeviceFromSubScada,
  getProjectSubScadasExportBundle,
} from './services/subScada.service.mjs';

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(payload));
}

function formatErrorPayload(error) {
  const payload = {
    ok: false,
    error: redactSecrets(String(error?.message || error || 'Request failed.')).slice(0, 600),
  };
  if (error?.code) payload.code = error.code;
  if (error?.category) payload.category = error.category;
  if (error?.tagLimit !== undefined) payload.tagLimit = error.tagLimit;
  if (error?.otherDevicesTags !== undefined) payload.otherDevicesTags = error.otherDevicesTags;
  if (error?.attempted !== undefined) payload.attempted = error.attempted;
  if (error?.remaining !== undefined) payload.remaining = error.remaining;
  return payload;
}

function isHandledPath(pathname) {
  return (
    pathname === '/api/projects' ||
    pathname.startsWith('/api/projects/') ||
    pathname === '/api/device-config' ||
    pathname === '/api/agent-settings' ||
    pathname.startsWith('/api/agent-settings/') ||
    pathname.startsWith('/api/ai-project/')
  );
}

/**
 * Create the modular AI Projects HTTP API handler and scoped communication storage adapter.
 *
 * @param {{ dataDir?: string, onAudit?: (action: string, detail: string) => void }} [options]
 */
export function createAiProjectsHandler({ dataDir, onAudit = null } = {}) {
  initProjectsDb(dataDir);

  const providerManager = createProviderManager({
    loadSettings: getSavedAgentSettings,
    saveSettings: saveAgentSettings,
  });

  function getScopedCommSettings(scope) {
    const projectId = projectIdFromScope(scope);
    if (!projectId) return null;
    const comm = getProjectCommunication(projectId);
    return {
      ok: true,
      scope,
      config: {
        version: 1,
        devices: comm.devices,
        mappings: comm.mappings,
      },
      revision: String(comm.revision),
      updatedAt: comm.updated_at,
      tagSummary: getProjectTagSummary(projectId),
    };
  }

  function saveScopedCommSettings(scope, config) {
    const projectId = projectIdFromScope(scope);
    if (!projectId) return null;
    return syncScopedCommSettings(projectId, config);
  }

  async function handle(req, res, pathname, url) {
    if (!isHandledPath(pathname)) return false;

    const method = req.method || 'GET';

    // Phase 6 (CRIT-01) defense-in-depth: AI project creation requires authenticated session when invoked over HTTP
    if (pathname.startsWith('/api/ai-project/') && !req?.builderSession?.authenticated) {
      sendJson(res, 401, { ok: false, code: 'BUILDER_AUTH_REQUIRED', error: 'Authentication required for AI project creation.' });
      return true;
    }

    try {
      // ==================== /api/projects ====================
      if (pathname === '/api/projects') {
        if (method === 'GET') {
          const q = url.searchParams.get('q') || '';
          const type = url.searchParams.get('type') || '';
          const includeSubParam = (url.searchParams.get('includeSubScadas') || '').trim().toLowerCase();
          const includeSubScadas = includeSubParam === '1' || includeSubParam === 'true' || includeSubParam === 'yes';
          const projects = listProjects({ q, type, includeSubScadas });
          sendJson(res, 200, { ok: true, projects });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonRequest(req);
          const project = createProject(body);
          onAudit?.('AI_PROJECT_CREATED', `${project.id}: ${project.name}`);
          sendJson(res, 201, { ok: true, project });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      if (pathname.startsWith('/api/projects/')) {
        const segments = pathname.slice('/api/projects/'.length).split('/').filter(Boolean);
        const projectId = segments[0];
        const subRoute = segments[1] || null;
        const subId = segments[2] || null;
        const nestedRoute = segments[3] || null;
        const nestedId = segments[4] || null;

        if (!projectId) {
          sendJson(res, 404, { ok: false, error: 'Project ID is required.' });
          return true;
        }

        // /api/projects/:id
        if (!subRoute) {
          if (method === 'GET') {
            const project = getProject(projectId);
            sendJson(res, 200, { ok: true, project });
            return true;
          }
          if (method === 'PATCH') {
            const body = await readJsonRequest(req);
            const renamed = renameProject(projectId, body);
            onAudit?.('AI_PROJECT_RENAMED', `${projectId}: ${renamed.name}`);
            sendJson(res, 200, { ok: true, ...renamed, project: renamed });
            return true;
          }
          if (method === 'PUT') {
            const body = await readJsonRequest(req);
            const project = updateProject(projectId, body);
            onAudit?.('AI_PROJECT_UPDATED', `${projectId}: rev ${project.revision}`);
            sendJson(res, 200, { ok: true, project });
            return true;
          }
          if (method === 'DELETE') {
            const result = deleteProject(projectId);
            onAudit?.('AI_PROJECT_DELETED', projectId);
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/builds
        if (subRoute === 'builds' && !subId) {
          if (method === 'GET') {
            const builds = listProjectBuilds(projectId);
            sendJson(res, 200, { ok: true, builds });
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/tag-limit
        if (subRoute === 'tag-limit' && !subId) {
          if (method === 'GET') {
            const summary = getProjectTagSummary(projectId);
            sendJson(res, 200, { ok: true, ...summary });
            return true;
          }
          if (method === 'PUT') {
            const body = await readJsonRequest(req);
            const nextLimit = body.tagLimit !== undefined ? body.tagLimit : body.tag_limit;
            const summary = updateProjectTagLimit(projectId, nextLimit);
            onAudit?.('AI_PROJECT_TAG_LIMIT', `${projectId}: tagLimit=${summary.tagLimit ?? 'unlimited'}`);
            sendJson(res, 200, { ok: true, ...summary });
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/profile-points?profileId=...&deviceId=...&deviceName=...&host=...&unitId=...
        if (subRoute === 'profile-points' && !subId) {
          if (method === 'GET') {
            const profileId = url.searchParams.get('profileId') || url.searchParams.get('profile_id');
            const deviceId = url.searchParams.get('deviceId') || url.searchParams.get('device_id') || undefined;
            const deviceName = url.searchParams.get('deviceName') || url.searchParams.get('device_name') || undefined;
            const host = url.searchParams.get('host') || url.searchParams.get('device_host') || undefined;
            const unitId = url.searchParams.get('unitId') || url.searchParams.get('unit_id') || url.searchParams.get('slave_id') || undefined;
            const result = getProfilePointsForDevice(projectId, { profileId, deviceId, deviceName, host, unitId });
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/save-device
        if (subRoute === 'save-device' && !subId) {
          if (method === 'POST') {
            const body = await readJsonRequest(req);
            const result = saveProjectDeviceWithTags(projectId, body);
            onAudit?.(
              'AI_PROJECT_DEVICE_SAVED',
              `${projectId}: ${result.device.name} (${result.tagSummary.currentDeviceTags} device tags / ${result.tagSummary.totalTags} total)`,
            );
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/devices/:deviceId
        if (subRoute === 'devices' && subId && segments.length === 3) {
          if (method === 'DELETE') {
            const result = deleteProjectDevice(projectId, subId);
            onAudit?.('AI_PROJECT_DEVICE_DELETED', `${projectId}: device=${subId}`);
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/hierarchy
        if (subRoute === 'hierarchy' && segments.length === 2) {
          if (method === 'GET') {
            const result = getProjectHierarchy(projectId);
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/sub-scadas
        if (subRoute === 'sub-scadas' && segments.length === 2) {
          if (method === 'GET') {
            const hierarchy = getProjectHierarchy(projectId);
            sendJson(res, 200, { ok: true, subScadas: hierarchy.subScadas });
            return true;
          }
          if (method === 'POST') {
            const body = await readJsonRequest(req);
            const result = createSubScadaUnderMain(projectId, body);
            onAudit?.('AI_SUB_SCADA_CREATED', `${projectId}: ${result.subScada.id} (${result.subScada.name})`);
            sendJson(res, 201, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/sub-scadas/assign-devices
        if (subRoute === 'sub-scadas' && subId === 'assign-devices' && segments.length === 3) {
          if (method === 'POST') {
            const body = await readJsonRequest(req);
            const result = assignMainDevicesToSubScadas(projectId, body);
            onAudit?.(
              'AI_SUB_SCADA_DEVICES_ASSIGNED',
              `${projectId}: ${result.assignedCount} assignment(s) across ${result.targetSubScadaIds.length} Sub-SCADA(s)`,
            );
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/sub-scadas/:subId
        if (subRoute === 'sub-scadas' && subId && subId !== 'assign-devices' && segments.length === 3) {
          if (method === 'PATCH') {
            const body = await readJsonRequest(req);
            const result = renameSubScadaUnderMain(projectId, subId, body);
            onAudit?.('AI_SUB_SCADA_RENAMED', `${projectId}: ${subId} -> ${result.subScada.name}`);
            sendJson(res, 200, result);
            return true;
          }
          if (method === 'DELETE') {
            const result = deleteSubScadaUnderMain(projectId, subId);
            onAudit?.('AI_SUB_SCADA_DELETED', `${projectId}: ${subId}`);
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // /api/projects/:id/sub-scadas/:subId/devices/:deviceId
        if (
          subRoute === 'sub-scadas' &&
          subId &&
          nestedRoute === 'devices' &&
          nestedId &&
          segments.length === 5
        ) {
          if (method === 'DELETE') {
            const result = removeDeviceFromSubScada(projectId, subId, nestedId);
            onAudit?.('AI_SUB_SCADA_DEVICE_REMOVED', `${projectId}/${subId}: device=${nestedId}`);
            sendJson(res, 200, result);
            return true;
          }
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        sendJson(res, 404, { ok: false, error: `Unknown project route: ${pathname}` });
        return true;
      }

      // ==================== /api/device-config ====================
      if (pathname === '/api/device-config') {
        if (method === 'GET') {
          const projectId = url.searchParams.get('project_id') || url.searchParams.get('projectId') || '';
          const result = listDeviceConfigs(projectId);
          sendJson(res, 200, {
            ok: true,
            ...result,
            incomplete: result.devices.filter(d => d.configuration_status === 'incomplete').length,
          });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonRequest(req);
          const projectId =
            url.searchParams.get('project_id') ||
            url.searchParams.get('projectId') ||
            body.project_id ||
            body.projectId ||
            '';
          const result = applyDeviceConfigAndSync(projectId, body);
          onAudit?.(
            'AI_DEVICE_CONFIG_UPDATED',
            `${projectId}: ${result.devices.length} devices, ${result.custom_columns.length} custom cols`,
          );
          sendJson(res, 200, result);
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // ==================== /api/agent-settings ====================
      if (pathname === '/api/agent-settings') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, settings: providerManager.getPublicSettings() });
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonRequest(req);
          const settings = providerManager.updateSettings(body);
          onAudit?.('AI_AGENT_SETTINGS_SAVED', `provider=${settings.provider}`);
          sendJson(res, 200, { ok: true, settings });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      if (pathname === '/api/agent-settings/models') {
        if (method === 'POST') {
          const body = await readJsonRequest(req);
          const providerName = body.provider || providerManager.getPublicSettings().provider;
          const models = await providerManager.listModels(providerName, body);
          sendJson(res, 200, { ok: true, provider: providerName, models });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      if (pathname === '/api/agent-settings/test') {
        if (method === 'POST') {
          const body = await readJsonRequest(req);
          const providerName = body.provider || providerManager.getPublicSettings().provider;
          const result = await providerManager.testProvider(providerName, body);
          sendJson(res, 200, { ok: Boolean(result?.ok), ...result });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // ==================== /api/ai-project/create-from-prompt ====================
      if (pathname === '/api/ai-project/create-from-prompt') {
        if (method === 'POST') {
          const body = await readJsonRequest(req);
          const result = await createProjectFromPrompt({
            prompt: body.prompt,
            providerManager,
            provider: body.provider,
            model: body.model,
          });
          onAudit?.(
            'AI_PROJECT_CREATED_FROM_PROMPT',
            `${result.project.id}: ${result.project.name} (${result.devices.length} devices via ${result.aiMeta.provider})`,
          );
          sendJson(res, 201, result);
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown AI projects route: ${pathname}` });
      return true;
    } catch (error) {
      if (!res.destroyed) {
        const status = error?.status >= 400 && error?.status <= 599 ? error.status : 400;
        sendJson(res, status, formatErrorPayload(error));
      }
      return true;
    }
  }

  return {
    handle,
    getScopedCommSettings,
    saveScopedCommSettings,
    getProjectSubScadasExportBundle,
    providerManager,
    close: () => closeProjectsDb(),
  };
}
