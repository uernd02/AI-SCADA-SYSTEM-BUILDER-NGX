// Application Service for AI Plant Auto-Builder (modules/plant-orchestrator).
// Single Source of Truth for both REST HTTP endpoints and MCP tool invocations.
// Zero external dependencies — Node.js built-ins + _core/httpUtils.mjs only.

import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  parseReferenceTopology,
  planPlantDeterministic,
  validateAndSanitizeLlmBlueprint,
} from '../domain/blueprintPlanner.mjs';
import { buildPlantOrchestratorPrompt } from '../domain/promptBuilder.mjs';

export const MODULE_ID = 'plant-orchestrator';
export const MODULE_VERSION = '1.0.0';

const VALID_STRATEGIES = new Set(['auto', 'deterministic', 'llm']);
const VALID_APPLY_MODES = new Set(['replace', 'merge']);
const READONLY_ROLES = new Set(['viewer', 'readonly', 'read-only', 'guest']);

const ALLOWED_SCENE_MUTATE_ROLES = new Set(['admin', 'administrator', 'engineer', 'publisher']);

function normalizeRole(role) {
  return String(role ?? 'engineer').trim().toLowerCase() || 'engineer';
}

export function assertCanModifyScene(role, { isAdmin = false } = {}) {
  if (isAdmin === true) return;
  const normalized = normalizeRole(role);
  if (READONLY_ROLES.has(normalized) || !ALLOWED_SCENE_MUTATE_ROLES.has(normalized)) {
    throw createHttpError(
      403,
      `Forbidden: role "${normalized}" is not permitted to execute build-and-apply.`,
      { code: 'FORBIDDEN', role: normalized }
    );
  }
}

function unwrapArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value.components)) return value.components;
    if (Array.isArray(value.items)) return value.items;
    if (Array.isArray(value.data)) return value.data;
    if (Array.isArray(value.results)) return value.results;
  }
  return [];
}

function tryExtractJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned) return null;

  // Direct JSON parse
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to fence/brace extraction
  }

  // Code fence extraction
  const fenceMatch = cleaned.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through
    }
  }

  // First balanced top-level `{ ... }`
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }

  return null;
}

async function withTimeout(promise, timeoutMs, label = 'Operation') {
  const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(createHttpError(504, `${label} timed out after ${limit}ms.`, { code: 'TIMEOUT' }));
    }, limit);
    timer.unref?.();
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(fetchImpl, url, options = {}, timeoutMs = 10000) {
  if (typeof fetchImpl !== 'function') {
    throw createHttpError(500, 'HTTP fetch implementation is not available.', { code: 'FETCH_UNAVAILABLE' });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Create the Plant Orchestrator application service.
 * All external integrations are optional so the module runs cleanly both mounted and standalone.
 *
 * @param {{
 *   componentService?: any,
 *   designService?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   providerManager?: any,
 *   onAudit?: ((action: string, detail: string) => void) | null,
 *   componentLibraryUrl?: string | null,
 *   designStudioUrl?: string | null,
 *   llmTimeoutMs?: number,
 *   httpTimeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} [deps]
 */
export function createOrchestratorService({
  componentService = null,
  designService = null,
  getProjectComm = null,
  getProjectMeta = null,
  providerManager = null,
  onAudit = null,
  componentLibraryUrl = null,
  designStudioUrl = null,
  llmTimeoutMs = 30000,
  httpTimeoutMs = 10000,
  fetchImpl = globalThis.fetch,
} = {}) {
  function emitAudit(action, detail) {
    if (typeof onAudit === 'function') {
      try {
        onAudit(action, typeof detail === 'string' ? detail : JSON.stringify(detail));
      } catch {
        // Never break orchestration on audit callback failure
      }
    }
  }

  function health() {
    return {
      ok: true,
      status: 'running',
      module: MODULE_ID,
      version: MODULE_VERSION,
      llmAvailable: Boolean(providerManager),
      deterministicReady: true,
      integrations: {
        componentLibrary: componentService ? 'in-process' : (componentLibraryUrl ? 'http' : 'inline-only'),
        designStudio: designService ? 'in-process' : (designStudioUrl ? 'http' : 'none'),
        projectComm: typeof getProjectComm === 'function' ? 'connected' : 'inline-only',
      },
    };
  }

  function parseReference(input = {}) {
    const src = input && typeof input === 'object' ? input : {};
    const refs = src.references && typeof src.references === 'object' ? src.references : src;
    const topology = parseReferenceTopology({
      processFlowText: refs.processFlowText,
      processFlowEdges: refs.processFlowEdges,
      dexpiXml: refs.dexpiXml,
    });
    return {
      ok: true,
      topology,
    };
  }

  async function resolveCommData({ projectId, devices, mappings }) {
    let resolvedDevices = Array.isArray(devices) ? devices : null;
    let resolvedMappings = Array.isArray(mappings) ? mappings : null;

    if ((!resolvedDevices || !resolvedMappings) && projectId && typeof getProjectComm === 'function') {
      const comm = await getProjectComm(projectId);
      if (!resolvedDevices) {
        resolvedDevices = Array.isArray(comm?.devices) ? comm.devices : [];
      }
      if (!resolvedMappings) {
        resolvedMappings = Array.isArray(comm?.mappings) ? comm.mappings : [];
      }
    }

    return {
      devices: resolvedDevices || [],
      mappings: resolvedMappings || [],
    };
  }

  async function resolveProjectName({ projectId, projectName }) {
    if (typeof projectName === 'string' && projectName.trim()) {
      return projectName.trim();
    }
    if (projectId && typeof getProjectMeta === 'function') {
      try {
        const meta = await getProjectMeta(projectId);
        if (meta && typeof meta.name === 'string' && meta.name.trim()) {
          return meta.name.trim();
        }
      } catch {
        // Non-fatal fallback
      }
    }
    return String(projectId || 'SCADA Plant').trim() || 'SCADA Plant';
  }

  async function resolveComponentsCatalog({ components, componentsCatalog }) {
    if (Array.isArray(components)) return components;
    if (Array.isArray(componentsCatalog)) return componentsCatalog;

    if (componentService) {
      if (typeof componentService.listComponents === 'function') {
        const res = await componentService.listComponents({ limit: 1000 });
        return unwrapArray(res);
      }
      if (typeof componentService.searchComponents === 'function') {
        const res = await componentService.searchComponents({ query: '', limit: 1000 });
        return unwrapArray(res);
      }
    }

    if (componentLibraryUrl) {
      const base = String(componentLibraryUrl).replace(/\/+$/, '');
      const candidates = [`${base}/components`, `${base}/api/component-library/components`];
      for (const endpoint of candidates) {
        try {
          const resp = await fetchJsonWithTimeout(fetchImpl, endpoint, { method: 'GET' }, httpTimeoutMs);
          if (resp.ok) {
            return unwrapArray(resp.json);
          }
        } catch {
          // Try next endpoint
        }
      }
    }

    return [];
  }

  async function invokeLlmForBlueprint(promptBundle, { provider, model } = {}) {
    if (!providerManager) {
      throw createHttpError(503, 'AI providerManager is not configured.', { code: 'LLM_UNAVAILABLE' });
    }

    const controller = new AbortController();
    const call = (async () => {
      if (typeof providerManager.generateJson === 'function') {
        return providerManager.generateJson({
          systemPrompt: promptBundle.systemPrompt,
          userPrompt: promptBundle.userPrompt,
          prompt: promptBundle.userPrompt,
          schema: promptBundle.schema,
          provider,
          model,
          signal: controller.signal,
        });
      }

      if (typeof providerManager.jsonChat === 'function') {
        return providerManager.jsonChat({
          systemPrompt: promptBundle.systemPrompt,
          userPrompt: promptBundle.userPrompt,
          schema: promptBundle.schema,
          provider,
          model,
          signal: controller.signal,
        });
      }

      if (typeof providerManager.analyze === 'function') {
        return providerManager.analyze({
          systemPrompt: promptBundle.systemPrompt,
          userPrompt: promptBundle.userPrompt,
          prompt: promptBundle.userPrompt,
          schema: promptBundle.schema,
          provider,
          model,
          signal: controller.signal,
        });
      }

      if (typeof providerManager.getProvider === 'function') {
        const activeProvider = providerManager.getProvider(provider, { model });
        if (activeProvider && typeof activeProvider.jsonChat === 'function') {
          return activeProvider.jsonChat({
            systemPrompt: promptBundle.systemPrompt,
            userPrompt: promptBundle.userPrompt,
            schema: promptBundle.schema,
            model,
            signal: controller.signal,
          });
        }
      }

      throw createHttpError(
        500,
        'Configured providerManager does not expose generateJson, jsonChat, analyze, or getProvider().jsonChat.',
        { code: 'LLM_INTERFACE_UNSUPPORTED' }
      );
    })();

    try {
      const rawResult = await withTimeout(call, llmTimeoutMs, 'LLM plant blueprint generation');
      const payload = rawResult?.json ?? rawResult?.blueprint ?? rawResult?.data ?? rawResult?.reply ?? rawResult;
      const parsed = tryExtractJsonObject(payload);
      if (!parsed) {
        throw createHttpError(502, 'LLM returned a response that could not be parsed as a blueprint JSON object.', {
          code: 'LLM_INVALID_JSON',
        });
      }
      return parsed;
    } catch (err) {
      controller.abort();
      throw err;
    }
  }

  /**
   * Plan a whole-plant 2D/3D SCADA blueprint (read-only preview, does not mutate design-studio DB).
   */
  async function planPlant(params = {}) {
    const input = params && typeof params === 'object' ? params : {};
    const strategy = String(input.strategy || 'auto').trim().toLowerCase();
    if (!VALID_STRATEGIES.has(strategy)) {
      throw createHttpError(
        400,
        `Invalid strategy "${input.strategy}". Expected one of: auto, deterministic, llm.`,
        { code: 'INVALID_STRATEGY' }
      );
    }

    const projectId = input.projectId ? String(input.projectId).trim() : '';
    const [{ devices, mappings }, resolvedProjectName, catalog] = await Promise.all([
      resolveCommData({ projectId, devices: input.devices, mappings: input.mappings }),
      resolveProjectName({ projectId, projectName: input.projectName }),
      resolveComponentsCatalog({ components: input.components, componentsCatalog: input.componentsCatalog }),
    ]);

    const references = input.references && typeof input.references === 'object' ? input.references : {};
    const autoConnect = input.autoConnect !== false && references.autoConnect !== false;

    const shouldTryLlm =
      strategy === 'llm' ||
      (strategy === 'auto' && Boolean(providerManager) && input.useLlm === true);

    if (shouldTryLlm) {
      const llmWarnings = [];
      if (!providerManager) {
        llmWarnings.push('LLM strategy requested, but providerManager is not configured; fell back to deterministic planner.');
      } else {
        try {
          const promptBundle = buildPlantOrchestratorPrompt({
            projectName: resolvedProjectName,
            devices,
            mappings,
            componentsCatalog: catalog,
            references,
          });
          const rawLlmBlueprint = await invokeLlmForBlueprint(promptBundle, {
            provider: input.provider,
            model: input.model,
          });
          const sanitized = validateAndSanitizeLlmBlueprint(rawLlmBlueprint, {
            projectId,
            projectName: resolvedProjectName,
            devices,
            mappings,
            componentsCatalog: catalog,
            references,
          });

          if (sanitized.ok && sanitized.blueprint.nodes.length > 0) {
            const matchedDeviceIds = new Set(sanitized.blueprint.nodes.map((n) => n.deviceId).filter(Boolean));
            const unmatchedDevices = devices
              .filter((d) => d && !matchedDeviceIds.has(String(d.id)))
              .map((d) => ({
                deviceId: String(d.id),
                deviceName: String(d.name || d.id),
                reason: 'Not placed by LLM blueprint.',
              }));

            const uniqueBoundTags = new Set(sanitized.blueprint.bindings.map((b) => b.tagKey));
            const summary = {
              deviceCount: devices.length,
              matchedCount: sanitized.blueprint.nodes.length,
              boundTagCount: uniqueBoundTags.size,
              bindingCount: sanitized.blueprint.bindings.length,
              edgeCount: sanitized.blueprint.edges.length,
              unmatchedDevices,
              warnings: [...llmWarnings, ...sanitized.warnings],
            };

            emitAudit('plant_orchestrator_plan', {
              projectId,
              strategyUsed: 'llm',
              deviceCount: summary.deviceCount,
              matchedCount: summary.matchedCount,
              boundTagCount: summary.boundTagCount,
              edgeCount: summary.edgeCount,
            });

            return {
              ok: true,
              projectId: projectId || null,
              strategyUsed: 'llm',
              blueprint: sanitized.blueprint,
              summary,
              rejected: sanitized.rejected,
            };
          }

          llmWarnings.push(
            `LLM blueprint yielded 0 valid nodes after validation (${sanitized.warnings.join(' ') || 'empty output'}); fell back to deterministic planner.`
          );
        } catch (err) {
          llmWarnings.push(
            `LLM planning failed (${err?.message || 'unknown error'}); fell back to deterministic planner.`
          );
        }
      }

      const fallback = planPlantDeterministic({
        projectId,
        projectName: resolvedProjectName,
        devices,
        mappings,
        componentsCatalog: catalog,
        references,
        autoConnect,
      });

      const mergedSummary = {
        ...fallback.summary,
        warnings: [...llmWarnings, ...fallback.summary.warnings],
      };

      emitAudit('plant_orchestrator_plan', {
        projectId,
        strategyUsed: 'deterministic-fallback',
        deviceCount: mergedSummary.deviceCount,
        matchedCount: mergedSummary.matchedCount,
      });

      return {
        ok: true,
        projectId: projectId || null,
        strategyUsed: 'deterministic-fallback',
        blueprint: fallback.blueprint,
        summary: mergedSummary,
      };
    }

    const deterministic = planPlantDeterministic({
      projectId,
      projectName: resolvedProjectName,
      devices,
      mappings,
      componentsCatalog: catalog,
      references,
      autoConnect,
    });

    emitAudit('plant_orchestrator_plan', {
      projectId,
      strategyUsed: 'deterministic',
      deviceCount: deterministic.summary.deviceCount,
      matchedCount: deterministic.summary.matchedCount,
      boundTagCount: deterministic.summary.boundTagCount,
      edgeCount: deterministic.summary.edgeCount,
    });

    return {
      ok: true,
      projectId: projectId || null,
      strategyUsed: 'deterministic',
      blueprint: deterministic.blueprint,
      summary: deterministic.summary,
    };
  }

  async function ensureTargetScene({ projectId, sceneId, projectName, role }) {
    if (sceneId && String(sceneId).trim()) {
      return String(sceneId).trim();
    }

    if (designService) {
      if (typeof designService.getOrCreateProjectScene === 'function') {
        const ensured = await designService.getOrCreateProjectScene(projectId, { name: projectName });
        const id = ensured?.id ?? ensured?.scene?.id ?? ensured?.sceneId;
        if (!id) {
          throw createHttpError(500, 'designService.getOrCreateProjectScene did not return a scene ID.', {
            code: 'SCENE_ID_MISSING',
          });
        }
        return String(id);
      }
      throw createHttpError(503, 'designService.getOrCreateProjectScene is not available and no sceneId was supplied.', {
        code: 'DESIGN_SERVICE_UNAVAILABLE',
      });
    }

    if (designStudioUrl) {
      const base = String(designStudioUrl).replace(/\/+$/, '');
      const candidates = [
        { url: `${base}/scenes/ensure`, body: { projectId, name: projectName } },
        { url: `${base}/api/design-studio/scenes/ensure`, body: { projectId, name: projectName } },
        { url: `${base}/scenes`, body: { projectId, name: projectName } },
      ];
      for (const cand of candidates) {
        const resp = await fetchJsonWithTimeout(
          fetchImpl,
          cand.url,
          {
            method: 'POST',
            headers: role ? { 'x-user-role': role } : {},
            body: JSON.stringify(cand.body),
          },
          httpTimeoutMs
        );
        if (resp.ok) {
          const id = resp.json?.id ?? resp.json?.scene?.id ?? resp.json?.sceneId;
          if (id) return String(id);
        }
      }
      throw createHttpError(502, `Could not ensure project scene via Design Studio at ${base}.`, {
        code: 'DESIGN_STUDIO_HTTP_ERROR',
      });
    }

    throw createHttpError(503, 'Design Studio service is not configured for build-and-apply.', {
      code: 'DESIGN_SERVICE_UNAVAILABLE',
    });
  }

function mapIsaProfileForDesignStudio(raw) {
  const norm = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (norm === 'industrial_color' || norm === 'industrial' || norm === 'color') {
    return 'industrial_color';
  }
  return 'isa101_high_perf';
}

function mapEdgeMediumForDesignStudio(raw) {
  const m = String(raw || '').trim().toLowerCase();
  if (m === 'fluid' || m === 'power' || m === 'air' || m === 'steam' || m === 'gas' || m === 'signal') {
    return m;
  }
  if (m === 'electrical' || m === 'electric' || m === 'conduit' || m === 'cable' || m === 'dc' || m === 'ac') {
    return 'power';
  }
  if (m === 'thermal' || m === 'heat') return 'steam';
  if (m === 'hvac' || m === 'duct' || m === 'compressed_air' || m === 'pneumatic') return 'air';
  if (m === 'fuel' || m === 'natural_gas' || m === 'biogas') return 'gas';
  if (m === 'comm' || m === 'control' || m === 'data' || m === 'telemetry' || m === 'modbus') return 'signal';
  return 'fluid';
}

function mapBehaviorTypeForDesignStudio(raw, writeGuard) {
  const b = String(raw || '').trim().toLowerCase();
  const canonical = new Set([
    'color_state',
    'alarm_blink',
    'liquid_fill',
    'rotate_rpm',
    'flow_animate',
    'value_badge',
    'visibility_toggle',
    'write_command',
  ]);
  if (canonical.has(b)) return b;
  if (b === 'command_toggle' || b === 'setpoint_control' || b === 'control_write' || b === 'write') {
    return 'write_command';
  }
  if (b === 'alarm_badge' || b === 'alarm' || b === 'fault_blink') return 'alarm_blink';
  if (b === 'fill_level' || b === 'level_fill' || b === 'tank_level') return 'liquid_fill';
  if (b === 'rotate_impeller' || b === 'rotate_speed' || b === 'rotate' || b === 'spin') return 'rotate_rpm';
  if (b === 'flow' || b === 'pipe_flow') return 'flow_animate';
  if (b === 'status_color' || b === 'valve_open' || b === 'state_color' || b === 'breaker_state') return 'color_state';
  if (b === 'visibility' || b === 'show_hide') return 'visibility_toggle';
  if (writeGuard?.enabled === true) return 'write_command';
  return 'value_badge';
}

function mapWriteGuardForDesignStudio(rawGuard) {
  if (!rawGuard || typeof rawGuard !== 'object') return {};
  const out = {};
  if (rawGuard.enabled !== undefined) out.enabled = Boolean(rawGuard.enabled);
  const confirm = rawGuard.confirmRequired ?? rawGuard.requireConfirmation;
  if (confirm !== undefined) out.confirmRequired = Boolean(confirm);
  if (rawGuard.min !== undefined && rawGuard.min !== null && Number.isFinite(Number(rawGuard.min))) {
    out.min = Number(rawGuard.min);
  }
  if (rawGuard.max !== undefined && rawGuard.max !== null && Number.isFinite(Number(rawGuard.max))) {
    out.max = Number(rawGuard.max);
  }
  const vt = rawGuard.valueType ?? rawGuard.dataType;
  if (typeof vt === 'string' && vt.trim()) {
    out.valueType = vt.trim().toLowerCase();
  }
  if (Array.isArray(rawGuard.allowedRoles)) {
    const validRoles = rawGuard.allowedRoles
      .map((r) => String(r || '').trim().toLowerCase())
      .filter((r) => r === 'operator' || r === 'engineer' || r === 'admin');
    if (validRoles.length > 0) out.allowedRoles = validRoles;
  } else if (typeof rawGuard.minRole === 'string' && rawGuard.minRole.trim()) {
    const mr = rawGuard.minRole.trim().toLowerCase();
    if (mr === 'admin') out.allowedRoles = ['admin'];
    else if (mr === 'engineer') out.allowedRoles = ['engineer', 'admin'];
    else out.allowedRoles = ['operator', 'engineer', 'admin'];
  }
  return out;
}

function adaptBlueprintForDesignStudio(bp, { sceneId = '' } = {}) {
  if (!bp || typeof bp !== 'object') return bp;

  // Intentionally omit global hardcoded layer `id` so design-studio scopes layer IDs uniquely per scene via `layerKey`.
  const layers = Array.isArray(bp.layers)
    ? bp.layers.map((l, idx) => {
        const key = String(l.layerKey || l.id || `floor-${idx}`).trim();
        return {
          layerKey: key,
          name: String(l.name || key),
          elevationM: Number.isFinite(Number(l.elevationM ?? l.elevation3d))
            ? Number(l.elevationM ?? l.elevation3d)
            : 0,
          visible: l.visible !== false,
          sortOrder: Number.isFinite(Number(l.sortOrder ?? l.level))
            ? Math.floor(Number(l.sortOrder ?? l.level))
            : idx,
        };
      })
    : [];

  const nodes = Array.isArray(bp.nodes)
    ? bp.nodes.map((n, idx) => {
        const nodeId = String(n.nodeId || n.id || `node_${idx + 1}`).trim();
        const p2 = n.pos2d && typeof n.pos2d === 'object' ? n.pos2d : {};
        const t3 = n.transform3d && typeof n.transform3d === 'object' ? n.transform3d : {};
        const pos3 = Array.isArray(t3.position)
          ? t3.position
          : [Number(t3.x) || 0, Number(t3.y) || 0, Number(t3.z) || 0];
        const rot3 = Array.isArray(t3.rotation)
          ? t3.rotation
          : [Number(t3.rx) || 0, Number(t3.ry) || 0, Number(t3.rz) || 0];
        const scl3 = Array.isArray(t3.scale)
          ? t3.scale
          : [
              Number.isFinite(Number(t3.sx)) && Number(t3.sx) > 0 ? Number(t3.sx) : 1,
              Number.isFinite(Number(t3.sy)) && Number(t3.sy) > 0 ? Number(t3.sy) : 1,
              Number.isFinite(Number(t3.sz)) && Number(t3.sz) > 0 ? Number(t3.sz) : 1,
            ];

        return {
          nodeId,
          componentId: String(n.componentId || '').trim(),
          deviceId: n.deviceId ?? null,
          layerId: n.layerId ?? null,
          label: String(n.label ?? n.deviceName ?? nodeId),
          pos2d: {
            x: Number(p2.x) || 0,
            y: Number(p2.y) || 0,
            width: Number(p2.width ?? p2.w) || 120,
            height: Number(p2.height ?? p2.h) || 90,
            rotation: Number(p2.rotation ?? p2.rot) || 0,
          },
          transform3d: {
            position: pos3,
            rotation: rot3,
            scale: scl3,
          },
          styleOverrides: n.styleOverrides && typeof n.styleOverrides === 'object' ? n.styleOverrides : {},
          locked: Boolean(n.locked),
        };
      })
    : [];

  const edgeFallbackPrefix = sceneId
    ? `edge_${String(sceneId).trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 24)}`
    : 'edge';

  const edges = Array.isArray(bp.edges)
    ? bp.edges.map((e, idx) => ({
        edgeId: String(e.edgeId || e.id || `${edgeFallbackPrefix}_${idx + 1}`).trim(),
        fromNodeId: String(e.fromNodeId || '').trim(),
        fromPortKey: String(e.fromPortKey || e.fromPort || 'out').trim() || 'out',
        toNodeId: String(e.toNodeId || '').trim(),
        toPortKey: String(e.toPortKey || e.toPort || 'in').trim() || 'in',
        medium: mapEdgeMediumForDesignStudio(e.medium),
        waypoints2d: Array.isArray(e.waypoints2d) ? e.waypoints2d : [],
        waypoints3d: Array.isArray(e.waypoints3d) ? e.waypoints3d : [],
        flowTagKey: e.flowTagKey ?? null,
      }))
    : [];

  const bindings = Array.isArray(bp.bindings)
    ? bp.bindings.map((b, idx) => {
        const writeGuard = mapWriteGuardForDesignStudio(b.writeGuard);
        return {
          bindingId: String(b.bindingId || b.id || `bind_${idx + 1}`).trim(),
          nodeId: String(b.nodeId || '').trim(),
          roleKey: String(b.roleKey || 'telemetry').trim() || 'telemetry',
          tagKey: String(b.tagKey || '').trim(),
          partKey: String(b.partKey || '').trim(),
          behaviorType: mapBehaviorTypeForDesignStudio(b.behaviorType, writeGuard),
          config: b.config && typeof b.config === 'object' ? b.config : {},
          writeGuard,
        };
      })
    : [];

  return {
    ...(bp.name || bp.sceneName ? { name: String(bp.name || bp.sceneName).trim() } : {}),
    isaProfile: mapIsaProfileForDesignStudio(bp.isaProfile),
    ...(bp.gridConfig && typeof bp.gridConfig === 'object' ? { gridConfig: bp.gridConfig } : {}),
    layers,
    nodes,
    edges,
    bindings,
  };
}

  async function applyToDesignStudio({ sceneId, blueprint, mode, author, comment, role }) {
    const adaptedBlueprint = adaptBlueprintForDesignStudio(blueprint, { sceneId });
    if (designService) {
      if (typeof designService.applyBlueprint !== 'function') {
        throw createHttpError(503, 'designService.applyBlueprint is not available.', {
          code: 'DESIGN_SERVICE_UNAVAILABLE',
        });
      }
      return designService.applyBlueprint(sceneId, adaptedBlueprint, {
        mode,
        author,
        comment,
        role,
      });
    }

    if (designStudioUrl) {
      const base = String(designStudioUrl).replace(/\/+$/, '');
      const encodedId = encodeURIComponent(sceneId);
      const candidates = [
        `${base}/scenes/${encodedId}/apply-blueprint`,
        `${base}/api/design-studio/scenes/${encodedId}/apply-blueprint`,
      ];
      let lastError = 'Design Studio apply-blueprint request failed.';
      for (const endpoint of candidates) {
        const resp = await fetchJsonWithTimeout(
          fetchImpl,
          endpoint,
          {
            method: 'POST',
            headers: role ? { 'x-scada-role': role, 'x-user-role': role } : {},
            body: JSON.stringify({ blueprint: adaptedBlueprint, mode, author, comment }),
          },
          httpTimeoutMs
        );
        if (resp.ok) {
          return resp.json?.scene ?? resp.json;
        }
        lastError = resp.json?.error || `HTTP ${resp.status}`;
        if (resp.status === 403 || resp.status === 400) {
          throw createHttpError(resp.status, lastError, { code: resp.json?.code || 'DESIGN_STUDIO_ERROR' });
        }
      }
      throw createHttpError(502, `Design Studio applyBlueprint failed: ${lastError}`, {
        code: 'DESIGN_STUDIO_HTTP_ERROR',
      });
    }

    throw createHttpError(503, 'Design Studio service is not configured for build-and-apply.', {
      code: 'DESIGN_SERVICE_UNAVAILABLE',
    });
  }

  /**
   * Plan a whole-plant blueprint and atomically apply it to Design Studio.
   */
  async function buildAndApply(params = {}) {
    const input = params && typeof params === 'object' ? params : {};

    // Strict RBAC check (viewer/read-only/operator cannot mutate scenes; custom is_admin roles allowed)
    assertCanModifyScene(input.role, { isAdmin: Boolean(input.isAdmin) });

    const mode = String(input.mode || 'replace').trim().toLowerCase();
    if (!VALID_APPLY_MODES.has(mode)) {
      throw createHttpError(
        400,
        `Invalid apply mode "${input.mode}". Expected "replace" or "merge".`,
        { code: 'INVALID_APPLY_MODE' }
      );
    }

    const projectId = input.projectId ? String(input.projectId).trim() : '';
    const explicitSceneId = input.sceneId ? String(input.sceneId).trim() : '';
    if (!projectId && !explicitSceneId) {
      throw createHttpError(400, 'projectId or sceneId is required for build-and-apply.', {
        code: 'PROJECT_ID_REQUIRED',
      });
    }

    const author = String(input.author || 'engineer').trim() || 'engineer';
    const plan = await planPlant({
      projectId,
      projectName: input.projectName,
      devices: input.devices,
      mappings: input.mappings,
      components: input.components,
      componentsCatalog: input.componentsCatalog,
      references: input.references,
      strategy: input.strategy || 'auto',
      useLlm: input.useLlm,
      provider: input.provider,
      model: input.model,
      autoConnect: input.autoConnect,
    });

    const targetSceneId = await ensureTargetScene({
      projectId,
      sceneId: explicitSceneId,
      projectName: plan.blueprint.sceneName,
      role: input.role,
    });

    const comment = String(
      input.comment ||
      `Auto-built plant scene (${plan.strategyUsed}, ${plan.summary.matchedCount} nodes, ${plan.summary.edgeCount} edges, ${plan.summary.boundTagCount} tags)`
    ).trim();

    const applied = await applyToDesignStudio({
      sceneId: targetSceneId,
      blueprint: plan.blueprint,
      mode,
      author,
      comment,
      role: input.role,
    });

    const scene = applied?.scene ?? applied;

    emitAudit('plant_orchestrator_build_and_apply', {
      projectId,
      sceneId: targetSceneId,
      mode,
      author,
      strategyUsed: plan.strategyUsed,
      matchedCount: plan.summary.matchedCount,
      edgeCount: plan.summary.edgeCount,
      boundTagCount: plan.summary.boundTagCount,
    });

    return {
      ok: true,
      sceneId: targetSceneId,
      mode,
      scene,
      blueprint: plan.blueprint,
      summary: plan.summary,
      strategyUsed: plan.strategyUsed,
    };
  }

  return {
    health,
    parseReference,
    planPlant,
    buildAndApply,
  };
}
