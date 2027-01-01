// Unified MCP (Model Context Protocol) Bridge for MERGE AI SCADA SYSTEM BUILDER.
// Aggregates declarative MCP tools from component-library, design-studio, plant-orchestrator,
// and any future module exposing `mcpTools`.
// Supports both mounted HTTP endpoints (/api/mcp/*) and direct CLI stdio JSON-RPC 2.0 mode:
//   node modules/_core/mcpBridge.mjs --stdio [--data-dir <dir>]
// Zero external dependencies — strictly Node.js built-ins only.

import { existsSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createHttpError, readJsonBody, sendJson } from './httpUtils.mjs';

const MCP_PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_SERVER_INFO = Object.freeze({
  name: 'merge-scada-mcp-bridge',
  version: '1.0.0',
});

const MOUNT_PREFIX = '/api/mcp';
const READONLY_ROLES = new Set(['viewer', 'readonly', 'read-only', 'guest']);

function stripMountPrefix(rawPath) {
  let clean = String(rawPath || '/').replace(/\/+/g, '/');
  if (clean === MOUNT_PREFIX || clean === `${MOUNT_PREFIX}/`) {
    return '/';
  }
  if (clean.startsWith(`${MOUNT_PREFIX}/`)) {
    clean = clean.slice(MOUNT_PREFIX.length) || '/';
  }
  if (!clean.startsWith('/')) {
    clean = `/${clean}`;
  }
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }
  return clean;
}

function resolveHeaderValue(req, names) {
  const headers = req?.headers || {};
  for (const name of names) {
    const raw = headers[name];
    if (Array.isArray(raw) && raw.length > 0) {
      const val = String(raw[0] || '').trim();
      if (val) return val;
    } else if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return '';
}

async function resolveIdentityFromSession(req, resolveSession) {
  const sess = await resolveSession(req);
  if (!sess || typeof sess !== 'object' || sess.authenticated === false) {
    throw createHttpError(401, 'Authentication required.', {
      code: 'UNAUTHORIZED',
    });
  }
  const userObj = sess.user && typeof sess.user === 'object' ? sess.user : sess;
  const isAdmin = Boolean(userObj.is_admin === true || userObj.is_admin === 1 || sess.is_admin === true);
  const rawRole = userObj.role ?? sess.role ?? (isAdmin ? 'admin' : '');
  const role = String(rawRole || '').trim().toLowerCase();
  if (!role) {
    throw createHttpError(401, 'Authenticated session has no valid RBAC role.', {
      code: 'UNAUTHORIZED',
    });
  }
  const actor = String(
    userObj.actor ??
    userObj.username ??
    userObj.name ??
    userObj.email ??
    userObj.id ??
    sess.actor ??
    sess.username ??
    sess.userId ??
    role
  ).trim() || role;
  return { authenticated: true, role, actor, is_admin: isAdmin };
}

function buildAuthenticatedHttpContext(identity, baseCtx = {}) {
  const { resolveSession: _ignored, role: _ignoredRole, actor: _ignoredActor, user: _ignoredUser, ...safeBase } =
    baseCtx && typeof baseCtx === 'object' ? baseCtx : {};
  return {
    ...safeBase,
    transport: 'http',
    authenticated: true,
    role: identity.role,
    actor: identity.actor,
    user: {
      role: identity.role,
      name: identity.actor,
      is_admin: Boolean(identity.is_admin),
    },
  };
}

function buildHttpContext(req, body, baseCtx = {}) {
  const { resolveSession: _ignored, ...safeBase } =
    baseCtx && typeof baseCtx === 'object' ? baseCtx : {};
  const headerRole = resolveHeaderValue(req, [
    'x-user-role',
    'x-scada-role',
    'x-ngx-role',
    'x-role',
    'x-auth-role',
  ]);
  const headerActor = resolveHeaderValue(req, [
    'x-user-actor',
    'x-ngx-actor',
    'x-actor',
    'x-user-name',
  ]);

  const role = String(
    headerRole ||
    body?.role ||
    safeBase?.role ||
    safeBase?.user?.role ||
    'engineer'
  ).trim().toLowerCase() || 'engineer';

  const actor = String(
    headerActor ||
    body?.actor ||
    safeBase?.actor ||
    safeBase?.user?.name ||
    role ||
    'engineer'
  ).trim() || 'engineer';

  return {
    ...safeBase,
    transport: 'http',
    role,
    actor,
    user: {
      ...(safeBase?.user && typeof safeBase.user === 'object' ? safeBase.user : {}),
      role,
      name: actor,
    },
  };
}

function serializeErrorPayload(err) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
    ? err.status
    : 500;
  const payload = {
    ok: false,
    error: String(err?.message || err || 'Internal server error.').slice(0, 800),
  };
  if (err?.code) payload.code = err.code;
  if (err?.references !== undefined) payload.references = err.references;
  if (err?.details !== undefined) payload.details = err.details;
  if (err?.confirmRequired !== undefined) payload.confirmRequired = err.confirmRequired;
  return { status, payload };
}

function jsonRpcError(id, code, message, data = undefined) {
  const error = { code, message: String(message || 'JSON-RPC error') };
  if (data !== undefined) error.data = data;
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error,
  };
}

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

/**
 * Create the unified MCP Bridge aggregating tools across mounted modules.
 *
 * @param {{
 *   modules?: Array<any> | Map<string, any>,
 *   tools?: Array<any>,
 *   serverInfo?: { name?: string, version?: string },
 *   protocolVersion?: string,
 * }} [options]
 */
export function createMcpBridge({
  modules = [],
  tools = [],
  serverInfo = DEFAULT_SERVER_INFO,
  protocolVersion = MCP_PROTOCOL_VERSION,
  resolveSession = null,
} = {}) {
  const defaultResolveSession = typeof resolveSession === 'function' ? resolveSession : null;
  /** @type {Map<string, { name: string, description: string, inputSchema: Record<string, any>, readOnly?: boolean, module: string, execute: Function }>} */
  const toolRegistry = new Map();
  /** @type {Set<string>} */
  const registeredModules = new Set();

  const resolvedServerInfo = {
    name: String(serverInfo?.name || DEFAULT_SERVER_INFO.name),
    version: String(serverInfo?.version || DEFAULT_SERVER_INFO.version),
  };

  function registerTools(toolList, moduleId = 'custom') {
    if (!Array.isArray(toolList)) return 0;
    let added = 0;
    const modName = String(moduleId || 'custom').trim() || 'custom';
    for (const rawTool of toolList) {
      if (!rawTool || typeof rawTool !== 'object') continue;
      const name = String(rawTool.name || '').trim();
      const executor = typeof rawTool.execute === 'function'
        ? rawTool.execute
        : (typeof rawTool.handler === 'function' ? rawTool.handler : null);
      if (!name || !executor) continue;

      const inputSchema =
        rawTool.inputSchema && typeof rawTool.inputSchema === 'object'
          ? rawTool.inputSchema
          : { type: 'object', properties: {} };

      toolRegistry.set(name, {
        name,
        description: String(rawTool.description || ''),
        inputSchema,
        ...(rawTool.readOnly !== undefined ? { readOnly: Boolean(rawTool.readOnly) } : {}),
        module: modName,
        execute: executor,
      });
      added++;
    }
    if (added > 0) {
      registeredModules.add(modName);
    }
    return added;
  }

  function registerModule(mod, explicitId = null) {
    if (!mod || typeof mod !== 'object') return 0;
    const modId = String(explicitId || mod.id || mod.manifest?.id || 'module').trim() || 'module';
    const modTools = Array.isArray(mod.mcpTools)
      ? mod.mcpTools
      : (typeof mod.getMcpTools === 'function' ? mod.getMcpTools() : null);
    if (!Array.isArray(modTools) || modTools.length === 0) return 0;
    return registerTools(modTools, modId);
  }

  if (modules instanceof Map) {
    for (const [id, mod] of modules.entries()) {
      registerModule(mod, id);
    }
  } else if (Array.isArray(modules)) {
    for (const mod of modules) {
      registerModule(mod);
    }
  }

  if (Array.isArray(tools) && tools.length > 0) {
    registerTools(tools, 'bridge');
  }

  /**
   * List all registered MCP tool descriptors.
   *
   * @param {{ includeModule?: boolean }} [opts]
   */
  function listTools({ includeModule = true } = {}) {
    const out = [];
    for (const entry of toolRegistry.values()) {
      const desc = {
        name: entry.name,
        description: entry.description,
        inputSchema: entry.inputSchema,
      };
      if (entry.readOnly !== undefined) {
        desc.annotations = { readOnlyHint: entry.readOnly };
      }
      if (includeModule) {
        desc.module = entry.module;
      }
      out.push(desc);
    }
    return out;
  }

  /**
   * Execute a registered MCP tool by name.
   *
   * @param {string} name
   * @param {Record<string, any>} [args]
   * @param {Record<string, any>} [ctx]
   */
  async function callTool(name, args = {}, ctx = {}) {
    const toolName = String(name || '').trim();
    if (!toolName) {
      throw createHttpError(400, 'Tool name is required.', { code: 'MISSING_TOOL_NAME' });
    }
    const entry = toolRegistry.get(toolName);
    if (!entry) {
      throw createHttpError(404, `Unknown MCP tool "${toolName}".`, {
        code: 'UNKNOWN_MCP_TOOL',
        tool: toolName,
      });
    }
    if (args !== null && args !== undefined && (typeof args !== 'object' || Array.isArray(args))) {
      throw createHttpError(400, 'Tool arguments must be a JSON object.', {
        code: 'INVALID_TOOL_ARGUMENTS',
      });
    }
    const callerRole = String(ctx?.role || ctx?.user?.role || '').trim().toLowerCase();
    const isAdminFlag = ctx?.user?.is_admin === true || ctx?.user?.is_admin === 1;
    const isReadOnlyTool = entry.readOnly === true;
    const ALLOWED_MUTATING_ROLES = new Set(['admin', 'administrator', 'engineer', 'publisher']);
    const canMutate = isAdminFlag || (callerRole && ALLOWED_MUTATING_ROLES.has(callerRole));
    if (!isReadOnlyTool && (READONLY_ROLES.has(callerRole) || (ctx?.authenticated === true && !canMutate) || (!canMutate && ctx?.transport === 'http'))) {
      throw createHttpError(
        403,
        `Forbidden: role "${callerRole || 'unknown'}" cannot invoke mutating MCP tool "${toolName}".`,
        { code: 'FORBIDDEN', tool: toolName, role: callerRole || 'unknown' }
      );
    }
    return await entry.execute(args || {}, ctx || {});
  }

  function health() {
    return {
      ok: true,
      status: 'running',
      bridge: resolvedServerInfo.name,
      version: resolvedServerInfo.version,
      protocolVersion,
      toolCount: toolRegistry.size,
      modules: [...registeredModules],
    };
  }

  /**
   * Handle a single MCP JSON-RPC 2.0 request or notification.
   * Returns `null` for notifications (no `id` field), or a JSON-RPC 2.0 response object.
   *
   * @param {any} message
   * @param {Record<string, any>} [ctx]
   */
  async function handleJsonRpc(message, ctx = {}) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return jsonRpcError(null, -32600, 'Invalid Request: expected a JSON-RPC 2.0 object.');
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    const id = hasId ? message.id : undefined;

    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !message.method.trim()) {
      return jsonRpcError(hasId ? id : null, -32600, 'Invalid Request: jsonrpc must be "2.0" and method must be a non-empty string.');
    }

    const method = message.method.trim();
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    // Notifications (no id) do not receive a JSON-RPC response
    if (!hasId && method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: resolvedServerInfo,
      });
    }

    if (method === 'notifications/initialized') {
      return hasId ? jsonRpcResult(id, {}) : null;
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      const mcpTools = listTools({ includeModule: false });
      return jsonRpcResult(id, { tools: mcpTools });
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name.trim() : '';
      if (!toolName) {
        return jsonRpcError(id, -32602, 'Invalid params: tools/call requires a non-empty string "name".');
      }
      if (!toolRegistry.has(toolName)) {
        return jsonRpcError(id, -32602, `Unknown tool "${toolName}".`, {
          code: 'UNKNOWN_MCP_TOOL',
          tool: toolName,
        });
      }
      const toolArgs = params.arguments ?? params.args ?? {};
      if (toolArgs !== null && (typeof toolArgs !== 'object' || Array.isArray(toolArgs))) {
        return jsonRpcError(id, -32602, 'Invalid params: "arguments" must be an object.');
      }

      try {
        const result = await callTool(toolName, toolArgs || {}, ctx);
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        return jsonRpcResult(id, {
          content: [{ type: 'text', text }],
          structuredContent: result,
          isError: false,
        });
      } catch (err) {
        const { status, payload } = serializeErrorPayload(err);
        if (status === 403 || status === 401) {
          return jsonRpcError(
            id,
            status === 401 ? -32001 : -32003,
            payload.error,
            { ...payload, status }
          );
        }
        const errContent = { ...payload, status };
        return jsonRpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(errContent, null, 2) }],
          structuredContent: errContent,
          isError: true,
        });
      }
    }

    if (!hasId) {
      return null;
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }

  /**
   * Handle mounted HTTP requests under /api/mcp/* (or bare /*).
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} [subPath]
   * @param {URL} [url]
   * @param {Record<string, any>} [ctx]
   * @returns {Promise<boolean>}
   */
  async function handleHttp(req, res, subPath, url, ctx = {}) {
    const method = String(req?.method || 'GET').toUpperCase();
    // Support both 5-arg handleHttp(req, res, subPath, url, ctx) and 4-arg handleHttp(req, res, subPath, ctx)
    let effectiveCtxInput = ctx && typeof ctx === 'object' ? ctx : {};
    let parsedUrl;
    if (url instanceof URL) {
      parsedUrl = url;
    } else {
      if (url && typeof url === 'object' && Object.keys(effectiveCtxInput).length === 0) {
        effectiveCtxInput = url;
      }
      parsedUrl = new URL(req?.url || '/', 'http://localhost');
    }
    const cleanPath = stripMountPrefix(subPath || parsedUrl.pathname);
    const effectiveResolveSession =
      typeof effectiveCtxInput?.resolveSession === 'function'
        ? effectiveCtxInput.resolveSession
        : defaultResolveSession;

    try {
      // GET /health
      if (cleanPath === '/health') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
          return true;
        }
        sendJson(res, 200, health());
        return true;
      }

      // When resolveSession is configured, fail closed 401 on all non-health routes before processing
      let sessionIdentity = null;
      if (effectiveResolveSession) {
        sessionIdentity = await resolveIdentityFromSession(req, effectiveResolveSession);
      }

      // GET /tools
      if (cleanPath === '/tools') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
          return true;
        }
        const toolList = listTools({ includeModule: true });
        sendJson(res, 200, {
          ok: true,
          count: toolList.length,
          modules: [...registeredModules],
          tools: toolList,
        });
        return true;
      }

      // POST /call
      if (cleanPath === '/call') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed. Use POST.' });
          return true;
        }
        const body = await readJsonBody(req, 4 * 1024 * 1024);
        const toolName = String(body?.name || body?.tool || '').trim();
        const toolArgs = body?.arguments ?? body?.args ?? {};
        const effectiveCtx = sessionIdentity
          ? buildAuthenticatedHttpContext(sessionIdentity, effectiveCtxInput)
          : buildHttpContext(req, body, effectiveCtxInput);
        const result = await callTool(toolName, toolArgs, effectiveCtx);
        sendJson(res, 200, {
          ok: true,
          tool: toolName,
          result,
        });
        return true;
      }

      // POST /rpc (JSON-RPC 2.0 single or batch)
      if (cleanPath === '/rpc') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed. Use POST.' });
          return true;
        }
        let payload;
        try {
          payload = await readJsonBody(req, 4 * 1024 * 1024);
        } catch (err) {
          sendJson(res, 400, jsonRpcError(null, -32700, err?.message || 'Parse error.'));
          return true;
        }

        const effectiveCtx = sessionIdentity
          ? buildAuthenticatedHttpContext(sessionIdentity, effectiveCtxInput)
          : buildHttpContext(req, Array.isArray(payload) ? null : payload, effectiveCtxInput);

        if (Array.isArray(payload)) {
          if (payload.length === 0) {
            sendJson(res, 400, jsonRpcError(null, -32600, 'Invalid Request: empty JSON-RPC batch.'));
            return true;
          }
          if (payload.length > 25) {
            sendJson(res, 400, jsonRpcError(null, -32600, 'Invalid Request: JSON-RPC batch size exceeds maximum of 25 items.'));
            return true;
          }
          const responses = [];
          for (const item of payload) {
            const resp = await handleJsonRpc(item, effectiveCtx);
            if (resp !== null) responses.push(resp);
          }
          if (responses.length === 0) {
            res.statusCode = 204;
            res.end();
            return true;
          }
          const allForbidden = responses.every((r) => r?.error?.data?.status === 403);
          sendJson(res, allForbidden ? 403 : 200, responses);
          return true;
        }

        const response = await handleJsonRpc(payload, effectiveCtx);
        if (response === null) {
          res.statusCode = 204;
          res.end();
          return true;
        }
        if (response?.error?.data?.status === 403) {
          sendJson(res, 403, {
            ...response,
            ok: false,
            code: response.error.data.code || 'FORBIDDEN',
          });
          return true;
        }
        sendJson(res, 200, response);
        return true;
      }

      return false;
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        const { status, payload } = serializeErrorPayload(err);
        sendJson(res, status, payload);
      }
      return true;
    }
  }

  return {
    registerTools,
    registerModule,
    listTools,
    callTool,
    handleJsonRpc,
    handleHttp,
    handle: handleHttp,
    health,
  };
}

/**
 * Run the MCP Bridge in newline-delimited JSON-RPC 2.0 stdio mode.
 * Loads component-library, design-studio, and plant-orchestrator against `dataDir`.
 *
 * @param {{ dataDir?: string, modulesDir?: string }} [options]
 */
export async function runStdioMcpServer({ dataDir, modulesDir } = {}) {
  const coreDir = path.dirname(fileURLToPath(import.meta.url));
  const resolvedModulesDir = modulesDir ? path.resolve(modulesDir) : path.resolve(coreDir, '..');
  const resolvedDataDir = dataDir ? path.resolve(dataDir) : path.resolve(resolvedModulesDir, '..', 'data');

  let componentLibraryMod = null;
  let designStudioMod = null;
  let plantOrchestratorMod = null;

  const compHttpPath = path.join(resolvedModulesDir, 'component-library', 'http.mjs');
  if (existsSync(compHttpPath)) {
    const mod = await import(pathToFileURL(compHttpPath).href);
    if (typeof mod.createComponentLibraryModule === 'function') {
      componentLibraryMod = mod.createComponentLibraryModule({
        dataDir: resolvedDataDir,
        checkComponentUsage: (componentId) =>
          designStudioMod?.service?.findComponentReferences?.(componentId) || [],
      });
    }
  }

  const designHttpPath = path.join(resolvedModulesDir, 'design-studio', 'http.mjs');
  if (existsSync(designHttpPath)) {
    const mod = await import(pathToFileURL(designHttpPath).href);
    if (typeof mod.createDesignStudioModule === 'function') {
      designStudioMod = mod.createDesignStudioModule({
        dataDir: resolvedDataDir,
        componentService: componentLibraryMod?.service || null,
      });
    }
  }

  const plantHttpPath = path.join(resolvedModulesDir, 'plant-orchestrator', 'http.mjs');
  if (existsSync(plantHttpPath)) {
    const mod = await import(pathToFileURL(plantHttpPath).href);
    if (typeof mod.createPlantOrchestratorModule === 'function') {
      plantOrchestratorMod = mod.createPlantOrchestratorModule({
        componentService: componentLibraryMod?.service || null,
        designService: designStudioMod?.service || null,
      });
    }
  }

  const bridge = createMcpBridge({
    modules: [componentLibraryMod, designStudioMod, plantOrchestratorMod].filter(Boolean),
  });

  const stdioCtx = {
    transport: 'stdio',
    role: String(process.env.MCP_ROLE || 'engineer').trim().toLowerCase() || 'engineer',
    actor: String(process.env.MCP_ACTOR || 'mcp-stdio').trim() || 'mcp-stdio',
  };

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    try { plantOrchestratorMod?.close?.(); } catch {}
    try { designStudioMod?.close?.(); } catch {}
    try { componentLibraryMod?.close?.(); } catch {}
  };

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  // Process lines sequentially so responses never interleave out of order
  let chain = Promise.resolve();
  rl.on('line', (rawLine) => {
    const line = String(rawLine || '').trim();
    if (!line) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        process.stdout.write(`${JSON.stringify(jsonRpcError(null, -32700, `Parse error: ${err?.message || 'Invalid JSON'}`))}\n`);
        return;
      }

      if (Array.isArray(msg)) {
        const responses = [];
        for (const item of msg) {
          const resp = await bridge.handleJsonRpc(item, stdioCtx);
          if (resp !== null) responses.push(resp);
        }
        if (responses.length > 0) {
          process.stdout.write(`${JSON.stringify(responses)}\n`);
        }
        return;
      }

      const response = await bridge.handleJsonRpc(msg, stdioCtx);
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }).catch((err) => {
      process.stderr.write(`[mcpBridge] stdio error: ${err?.message || err}\n`);
    });
  });

  await new Promise((resolve) => {
    const finish = () => {
      chain.finally(() => {
        cleanup();
        resolve();
      });
    };
    rl.on('close', finish);
    process.once('SIGINT', () => {
      rl.close();
    });
    process.once('SIGTERM', () => {
      rl.close();
    });
  });
}

// Direct CLI entrypoint: node modules/_core/mcpBridge.mjs --stdio [--data-dir <dir>]
const isMain = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
);

if (isMain) {
  const args = process.argv.slice(2);
  let useStdio = false;
  let dataDir;
  let modulesDir;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--stdio') {
      useStdio = true;
    } else if (arg === '--data-dir' && args[i + 1]) {
      dataDir = args[++i];
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--modules-dir' && args[i + 1]) {
      modulesDir = args[++i];
    } else if (arg.startsWith('--modules-dir=')) {
      modulesDir = arg.slice('--modules-dir='.length);
    }
  }

  if (useStdio) {
    runStdioMcpServer({ dataDir, modulesDir }).catch((err) => {
      process.stderr.write(`[mcpBridge] Fatal stdio startup error: ${err?.stack || err}\n`);
      process.exitCode = 1;
    });
  } else {
    process.stderr.write('Usage: node modules/_core/mcpBridge.mjs --stdio [--data-dir <dir>]\n');
    process.exitCode = 1;
  }
}
