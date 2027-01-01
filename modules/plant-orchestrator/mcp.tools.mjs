// MCP Tool Definitions for AI Plant Auto-Builder (modules/plant-orchestrator).
// Delegates strictly to orchestratorService (Single Source of Truth for REST & MCP).
// Zero external dependencies.

/**
 * Create MCP tool descriptors backed by `orchestratorService`.
 *
 * @param {ReturnType<import('./service/orchestratorService.mjs').createOrchestratorService>} service
 */
export function createPlantOrchestratorMcpTools(service) {
  if (!service || typeof service.planPlant !== 'function') {
    throw new Error('createPlantOrchestratorMcpTools requires an initialized orchestratorService.');
  }

  const tools = [
    {
      name: 'plant_plan_from_project',
      description:
        'Generate a preview of a whole-plant 2D/3D SCADA scene blueprint (ISA-95 zoned layout, port-to-port process edges, and verified semantic tag bindings) without mutating the database.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID to load comm devices and tag mappings from.' },
          projectName: { type: 'string', description: 'Optional display name for the generated plant scene.' },
          devices: { type: 'array', description: 'Optional inline list of project devices.' },
          mappings: { type: 'array', description: 'Optional inline list of project tag mappings.' },
          components: { type: 'array', description: 'Optional inline component catalog.' },
          references: {
            type: 'object',
            description: 'Optional engineering references (processFlowText, processFlowEdges, dexpiXml, isaProfile, floorPlanZones).',
            properties: {
              processFlowText: { type: 'string' },
              processFlowEdges: { type: 'array' },
              dexpiXml: { type: 'string' },
              isaProfile: { type: 'string' },
              floorPlanZones: { type: 'object' },
              autoConnect: { type: 'boolean' },
            },
          },
          strategy: {
            type: 'string',
            enum: ['auto', 'deterministic', 'llm'],
            default: 'auto',
            description: 'Planning strategy: deterministic (offline, zero-LLM), llm, or auto.',
          },
          useLlm: { type: 'boolean', description: 'When strategy is auto, set true to prefer LLM planning if available.' },
          provider: { type: 'string', description: 'Optional AI provider override (ollama, gemini, openai).' },
          model: { type: 'string', description: 'Optional AI model override.' },
        },
      },
      async execute(args = {}) {
        return service.planPlant(args || {});
      },
    },
    {
      name: 'plant_build_and_apply',
      description:
        'Plan a whole-plant 2D/3D SCADA scene blueprint and atomically apply it to Design Studio in replace or merge mode. Requires non-viewer role.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID whose scene should be built and updated.' },
          projectName: { type: 'string', description: 'Optional scene name override.' },
          sceneId: { type: 'string', description: 'Optional explicit Design Studio scene ID.' },
          mode: {
            type: 'string',
            enum: ['replace', 'merge'],
            default: 'replace',
            description: 'How to apply the blueprint into the target scene.',
          },
          devices: { type: 'array', description: 'Optional inline devices list.' },
          mappings: { type: 'array', description: 'Optional inline tag mappings list.' },
          components: { type: 'array', description: 'Optional inline component catalog.' },
          references: { type: 'object', description: 'Optional process flow / DEXPI XML / ISA profile / floorPlanZones references.' },
          strategy: {
            type: 'string',
            enum: ['auto', 'deterministic', 'llm'],
            default: 'auto',
          },
          useLlm: { type: 'boolean' },
          author: { type: 'string', default: 'engineer' },
          role: { type: 'string', default: 'engineer', description: 'Caller RBAC role (viewer is forbidden).' },
          comment: { type: 'string', description: 'Optional revision audit comment.' },
        },
      },
      async execute(args = {}, ctx = {}) {
        const effectiveRole = ctx?.role || ctx?.user?.role || args?.role || 'engineer';
        const effectiveAuthor = args?.author || ctx?.user?.name || ctx?.author || 'engineer';
        const isAdmin = Boolean(ctx?.user?.is_admin === true || ctx?.user?.is_admin === 1);
        return service.buildAndApply({
          ...(args || {}),
          role: effectiveRole,
          author: effectiveAuthor,
          isAdmin,
        });
      },
    },
    {
      name: 'plant_parse_reference',
      description:
        'Parse process flow text (e.g., "Tank-1 -> Pump-1 -> Valve-1") and/or simplified DEXPI XML into a normalized equipment and connection topology preview.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          processFlowText: { type: 'string', description: 'Single-line or multi-line process flow description.' },
          processFlowEdges: { type: 'array', description: 'Explicit process flow edges array.' },
          dexpiXml: { type: 'string', description: 'Simplified DEXPI / Proteus P&ID XML document.' },
        },
      },
      async execute(args = {}) {
        return service.parseReference(args || {});
      },
    },
  ];

  // Expose both `execute` and `handler` aliases on each descriptor for MCP host compatibility
  return tools.map((tool) => ({
    ...tool,
    handler: tool.execute,
  }));
}
