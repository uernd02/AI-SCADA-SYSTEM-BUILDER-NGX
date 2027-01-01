// MCP Tool Definitions for Build Design (2D/3D Studio).
// Strictly delegates to designService.mjs (Single Source of Truth); zero direct DB access.
// Enforces IEC 62443 RBAC on all mutating tools.

import { createHttpError } from '../_core/httpUtils.mjs';
import { isViewerRole, normalizeRole } from './domain/contracts.mjs';

const READ_ONLY_ROLES = new Set(['viewer', 'readonly', 'read-only', 'read_only', 'guest']);

function assertWriteAuthorized(ctx = {}, args = {}) {
  const rawRole = ctx?.role ?? ctx?.user?.role ?? args?.role ?? '';
  const normRole = normalizeRole(rawRole);
  if (normRole && (isViewerRole(normRole) || READ_ONLY_ROLES.has(normRole))) {
    throw createHttpError(
      403,
      `IEC 62443 RBAC denied: role "${normRole}" is read-only and cannot execute mutating Design Studio MCP tools.`,
      { code: 'FORBIDDEN', role: normRole }
    );
  }
}

/**
 * Create declarative MCP tool definitions backed by designService.
 *
 * @param {ReturnType<import('./service/designService.mjs').createDesignStudioService>} service
 */
export function createDesignStudioMcpTools(service) {
  const tools = [
    {
      name: 'design_get_or_create_scene',
      description: 'Get the primary 2D/3D design scene for a project, or create a default scene if none exists yet.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target SCADA project ID.' },
          name: { type: 'string', description: 'Optional scene display name when creating.' },
          isaProfile: {
            type: 'string',
            enum: ['isa101_high_perf', 'industrial_color'],
            description: 'ISA-101 display profile.',
          },
          viewMode: {
            type: 'string',
            enum: ['2d', '3d', 'split'],
            description: 'Persisted studio view mode (2d, 3d, or split).',
          },
        },
        required: ['projectId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        const result = service.getOrCreateProjectScene(args.projectId, {
          name: args.name,
          isaProfile: args.isaProfile,
          viewMode: args.viewMode,
        });
        const comm = service.getProjectDevicesAndTags(args.projectId);
        return {
          ...result,
          devices: comm.devices,
          mappings: comm.mappings,
        };
      },
    },
    {
      name: 'design_get_scene',
      description: 'Fetch a full design scene including viewMode, layers, nodes, edges, tag bindings, and Scratch-style logicRules.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string', description: 'Design scene ID.' },
        },
        required: ['sceneId'],
      },
      execute: async (args = {}) => ({
        scene: service.getScene(args.sceneId),
      }),
    },
    {
      name: 'design_apply_blueprint',
      description: 'Atomically apply a full or partial 2D/3D scene blueprint (viewMode, layers, nodes, edges, bindings, logicRules) with automatic pre-apply revision backup.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string', description: 'Target scene ID.' },
          blueprint: {
            type: 'object',
            description: 'Blueprint payload containing optional name, isaProfile, viewMode, gridConfig, layers, nodes, edges, bindings, logicRules.',
          },
          mode: {
            type: 'string',
            enum: ['replace', 'merge'],
            default: 'replace',
            description: 'Whether to replace the scene graph or merge into existing nodes.',
          },
          author: { type: 'string', description: 'Author recorded in revision history.' },
          comment: { type: 'string', description: 'Revision comment.' },
        },
        required: ['sceneId', 'blueprint'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        return service.applyBlueprint(args.sceneId, args.blueprint, {
          mode: args.mode || 'replace',
          author: args.author || ctx?.author || ctx?.user?.name || 'mcp-agent',
          comment: args.comment || 'Blueprint applied via MCP',
        });
      },
    },
    {
      name: 'design_add_node',
      description: 'Add a component instance node to a design scene.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          nodeId: { type: 'string' },
          componentId: { type: 'string' },
          deviceId: { type: 'string' },
          layerId: { type: 'string' },
          label: { type: 'string' },
          pos2d: { type: 'object' },
          transform3d: { type: 'object' },
          styleOverrides: { type: 'object' },
          locked: { type: 'boolean' },
        },
        required: ['sceneId', 'componentId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        const { sceneId, ...nodeInput } = args;
        return { node: service.addNode(sceneId, nodeInput) };
      },
    },
    {
      name: 'design_update_node',
      description: 'Update position, 3D transform, label, device link, or style overrides of an existing node.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          nodeId: { type: 'string' },
          componentId: { type: 'string' },
          deviceId: { type: ['string', 'null'] },
          layerId: { type: ['string', 'null'] },
          label: { type: 'string' },
          pos2d: { type: 'object' },
          transform3d: { type: 'object' },
          styleOverrides: { type: 'object' },
          locked: { type: 'boolean' },
        },
        required: ['sceneId', 'nodeId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        const { sceneId, nodeId, ...patch } = args;
        return { node: service.updateNode(sceneId, nodeId, patch) };
      },
    },
    {
      name: 'design_delete_node',
      description: 'Delete a single node and cascade-delete ONLY its attached edges and bindings without touching other nodes.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          nodeId: { type: 'string' },
        },
        required: ['sceneId', 'nodeId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        return service.deleteNode(args.sceneId, args.nodeId);
      },
    },
    {
      name: 'design_connect_ports',
      description: 'Connect an output port of one node to an input port of another node with a process medium edge.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          edgeId: { type: 'string' },
          fromNodeId: { type: 'string' },
          fromPortKey: { type: 'string', default: 'out' },
          toNodeId: { type: 'string' },
          toPortKey: { type: 'string', default: 'in' },
          medium: {
            type: 'string',
            enum: ['fluid', 'power', 'air', 'steam', 'gas', 'signal'],
            default: 'fluid',
          },
          waypoints2d: { type: 'array' },
          waypoints3d: { type: 'array' },
          flowTagKey: { type: ['string', 'null'] },
        },
        required: ['sceneId', 'fromNodeId', 'toNodeId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        const { sceneId, ...edgeInput } = args;
        return { edge: service.addEdge(sceneId, edgeInput) };
      },
    },
    {
      name: 'design_bind_tag',
      description: 'Bind a real project telemetry or command tag to a node role/part with a declarative behavior and optional IEC 62443 writeGuard.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          nodeId: { type: 'string' },
          bindingId: { type: 'string' },
          roleKey: { type: 'string' },
          tagKey: { type: 'string' },
          partKey: { type: 'string' },
          behaviorType: {
            type: 'string',
            enum: [
              'color_state',
              'alarm_blink',
              'liquid_fill',
              'rotate_rpm',
              'rotate_angle',
              'translate',
              'scale',
              'flow_animate',
              'value_badge',
              'visibility_toggle',
              'write_command',
              'logic_rule',
            ],
          },
          config: { type: 'object' },
          writeGuard: { type: 'object' },
        },
        required: ['sceneId', 'nodeId', 'roleKey', 'tagKey', 'behaviorType'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        const { sceneId, nodeId, ...bindingInput } = args;
        return { binding: service.upsertBinding(sceneId, nodeId, bindingInput) };
      },
    },
    {
      name: 'design_auto_bind_device',
      description: 'Semantically auto-bind real device tags to a node using its component tagContracts.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          nodeId: { type: 'string' },
          deviceId: { type: 'string' },
          tagContracts: { type: 'array', description: 'Optional explicit tagContracts override.' },
          mappings: { type: 'array', description: 'Optional explicit tag mappings override.' },
          replaceExisting: { type: 'boolean', default: false },
        },
        required: ['sceneId', 'nodeId'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        return service.autoBindNode(args.sceneId, args.nodeId, {
          deviceId: args.deviceId,
          tagContracts: args.tagContracts,
          mappings: args.mappings,
          replaceExisting: Boolean(args.replaceExisting),
        });
      },
    },
    {
      name: 'design_validate_scene',
      description: 'Validate scene graph integrity (dangling edges/bindings, duplicate IDs, missing components, required contracts, write guards).',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
        },
        required: ['sceneId'],
      },
      execute: async (args = {}) => service.validateScene(args.sceneId),
    },
    {
      name: 'design_rollback_revision',
      description: 'Atomically roll back a design scene to a previously saved revision number.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          sceneId: { type: 'string' },
          revisionNumber: { type: 'integer', minimum: 1 },
          author: { type: 'string' },
        },
        required: ['sceneId', 'revisionNumber'],
      },
      execute: async (args = {}, ctx = {}) => {
        assertWriteAuthorized(ctx, args);
        return service.rollbackRevision(args.sceneId, args.revisionNumber, {
          author: args.author || ctx?.author || ctx?.user?.name || 'mcp-agent',
        });
      },
    },
  ];

  // Attach handler alias for MCP host compatibility
  for (const tool of tools) {
    tool.handler = tool.execute;
  }

  return tools;
}

/**
 * Helper to look up and invoke a Design Studio MCP tool by name.
 *
 * @param {ReturnType<typeof createDesignStudioMcpTools>} tools
 * @param {string} name
 * @param {Record<string, any>} [args]
 * @param {Record<string, any>} [ctx]
 */
export async function invokeDesignStudioMcpTool(tools, name, args = {}, ctx = {}) {
  const tool = Array.isArray(tools) ? tools.find((t) => t.name === name) : null;
  if (!tool) {
    throw Object.assign(new Error(`Unknown Design Studio MCP tool "${name}".`), {
      status: 404,
      code: 'UNKNOWN_MCP_TOOL',
    });
  }
  return tool.execute(args, ctx);
}
