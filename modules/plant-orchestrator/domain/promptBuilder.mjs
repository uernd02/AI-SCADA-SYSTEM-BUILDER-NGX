// Pure Prompt Builder for AI Plant Auto-Builder (modules/plant-orchestrator).
// STRICTLY PURE: zero I/O, zero DB, zero external dependencies.
// Generates compact, strict JSON-only prompts for Ollama / Gemini / OpenAI providers.

import { DEFAULT_ISA_PROFILE, parseReferenceTopology } from './blueprintPlanner.mjs';

export const BLUEPRINT_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  required: ['sceneName', 'isaProfile', 'nodes', 'edges', 'bindings'],
  properties: {
    sceneName: { type: 'string' },
    isaProfile: { type: 'string' },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'deviceId', 'label', 'componentId', 'layerId', 'pos2d', 'transform3d'],
        properties: {
          id: { type: 'string' },
          deviceId: { type: 'string' },
          label: { type: 'string' },
          componentId: { type: 'string' },
          layerId: { type: 'string', enum: ['ground', 'mezzanine', 'rooftop'] },
          pos2d: {
            type: 'object',
            required: ['x', 'y', 'w', 'h', 'rot'],
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              w: { type: 'number' },
              h: { type: 'number' },
              rot: { type: 'number' },
            },
          },
          transform3d: {
            type: 'object',
            required: ['x', 'y', 'z', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'],
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              z: { type: 'number' },
              rx: { type: 'number' },
              ry: { type: 'number' },
              rz: { type: 'number' },
              sx: { type: 'number' },
              sy: { type: 'number' },
              sz: { type: 'number' },
            },
          },
        },
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'fromNodeId', 'fromPort', 'toNodeId', 'toPort', 'medium', 'lineType'],
        properties: {
          id: { type: 'string' },
          fromNodeId: { type: 'string' },
          fromPort: { type: 'string' },
          toNodeId: { type: 'string' },
          toPort: { type: 'string' },
          medium: { type: 'string' },
          lineType: { type: 'string', enum: ['pipe', 'conduit', 'duct', 'signal'] },
          label: { type: 'string' },
        },
      },
    },
    bindings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['nodeId', 'tagKey', 'roleKey', 'partKey', 'behaviorType'],
        properties: {
          nodeId: { type: 'string' },
          tagKey: { type: 'string' },
          roleKey: { type: 'string' },
          partKey: { type: 'string' },
          behaviorType: { type: 'string' },
          config: { type: 'object' },
        },
      },
    },
  },
});

function summarizeDevicesWithTags(devices = [], mappings = []) {
  const mappingsByDevice = new Map();
  for (const m of Array.isArray(mappings) ? mappings : []) {
    if (!m || m.enabled === false) continue;
    const devId = String(m.deviceId || '').trim();
    const tagKey = String(m.tag ?? m.tagKey ?? m.name ?? '').trim();
    if (!devId || !tagKey) continue;
    if (!mappingsByDevice.has(devId)) mappingsByDevice.set(devId, []);
    mappingsByDevice.get(devId).push({
      tagKey,
      type: m.type || 'number',
      unit: m.unit || '',
      writable: Boolean(
        m.writeEnabled === true ||
        m.writable === true ||
        m.access === 'write' ||
        m.access === 'read-write'
      ),
      ...(m.writeMin !== undefined && m.writeMin !== null ? { writeMin: Number(m.writeMin) } : {}),
      ...(m.writeMax !== undefined && m.writeMax !== null ? { writeMax: Number(m.writeMax) } : {}),
    });
  }

  return (Array.isArray(devices) ? devices : []).map((d) => ({
    id: String(d.id ?? '').trim(),
    name: String(d.name ?? d.id ?? '').trim(),
    type: d.type || d.deviceType || d.category || '',
    protocol: d.protocol || '',
    tags: mappingsByDevice.get(String(d.id ?? '').trim()) || [],
  }));
}

function summarizeCandidateComponents(componentsCatalog = []) {
  return (Array.isArray(componentsCatalog) ? componentsCatalog : [])
    .filter((c) => c && (c.id || c.componentId))
    .map((c) => ({
      id: String(c.id ?? c.componentId).trim(),
      name: c.name || c.id || c.componentId,
      category: c.categoryName || c.category || '',
      isaRole: c.isaRole || '',
      zone: c.zone || c.defaultZone || c.layer || '',
      ports: Array.isArray(c.ports)
        ? c.ports.map((p) => ({
            id: p.id || p.key || p.name,
            direction: p.direction || p.dir || 'bidirectional',
            type: p.type || p.medium || 'process',
          }))
        : [],
      tagContracts: Array.isArray(c.tagContracts)
        ? c.tagContracts.map((tc) => ({
            roleKey: tc.roleKey || tc.role || tc.key || 'telemetry',
            partKey: tc.partKey || tc.part || 'body',
            behaviorType: tc.behaviorType || tc.behavior || 'kpi_readout',
            writable: Boolean(tc.writable || tc.isWritable),
            matchPatterns: Array.isArray(tc.matchPatterns) ? tc.matchPatterns.slice(0, 6) : [],
          }))
        : [],
    }));
}

/**
 * Build a compact, strict JSON-only prompt for LLM-assisted whole-plant layout & binding.
 *
 * @param {{
 *   projectName?: string,
 *   devices?: Array<Record<string, any>>,
 *   mappings?: Array<Record<string, any>>,
 *   componentsCatalog?: Array<Record<string, any>>,
 *   references?: Record<string, any>,
 * }} params
 * @returns {{ systemPrompt: string, userPrompt: string, schema: Record<string, any>, stats: { deviceCount: number, tagCount: number, componentCount: number } }}
 */
export function buildPlantOrchestratorPrompt({
  projectName = 'SCADA Plant',
  devices = [],
  mappings = [],
  componentsCatalog = [],
  references = {},
} = {}) {
  const refs = references && typeof references === 'object' ? references : {};
  const isaProfile = String(refs.isaProfile || DEFAULT_ISA_PROFILE).trim() || DEFAULT_ISA_PROFILE;
  const compactDevices = summarizeDevicesWithTags(devices, mappings);
  const compactComponents = summarizeCandidateComponents(componentsCatalog);
  const parsedTopology = parseReferenceTopology(refs);

  const systemPrompt = [
    'You are an industrial ISA-95 / ISA-101 SCADA Plant Auto-Builder.',
    'Generate a valid 2D and 3D whole-plant blueprint JSON object from the exact project devices, real tag mappings, and component catalog provided.',
    'STRICT ANTI-HALLUCINATION RULES:',
    '1. Output ONLY a single valid JSON object matching the required schema. No markdown fences, no commentary, no extra text.',
    '2. Every node.componentId MUST be copied verbatim from candidateComponents[].id. Never invent component IDs.',
    '3. Every binding.tagKey MUST be copied verbatim from devices[].tags[].tagKey. Never invent or rename tag keys.',
    '4. Every edge.fromNodeId, edge.toNodeId, and binding.nodeId MUST match an existing node.id in nodes[]. No self-loops.',
    '5. Group equipment into ISA-95 zones: "ground" (y=0, process/tanks/pumps/valves/motors), "mezzanine" (y=4.5, switchgear/transformers/meters), "rooftop" (y=9.0, solar/hvac).',
    '6. All coordinates in pos2d and transform3d MUST be finite numbers with ZERO overlapping bounding boxes.',
  ].join('\n');

  const compactReferences = {
    isaProfile,
    ...(typeof refs.processFlowText === 'string' && refs.processFlowText.trim()
      ? { processFlowText: refs.processFlowText.trim() }
      : {}),
    ...(parsedTopology.edges.length > 0
      ? { parsedTopologyEdges: parsedTopology.edges.map((e) => ({ from: e.from, to: e.to, medium: e.medium, lineType: e.lineType })) }
      : {}),
    ...(parsedTopology.equipment.length > 0
      ? { dexpiEquipment: parsedTopology.equipment.map((eq) => ({ id: eq.id, tagName: eq.tagName, componentClass: eq.componentClass })) }
      : {}),
    ...(refs.floorPlanZones ? { floorPlanZones: refs.floorPlanZones } : {}),
    ...(typeof refs.layoutHints === 'string' && refs.layoutHints.trim() ? { layoutHints: refs.layoutHints.trim() } : {}),
  };

  const payload = {
    projectName: String(projectName || 'SCADA Plant').trim(),
    references: compactReferences,
    devices: compactDevices,
    candidateComponents: compactComponents,
    requiredOutputKeys: ['sceneName', 'isaProfile', 'nodes', 'edges', 'bindings'],
  };

  const userPrompt = [
    'Build the whole-plant SCADA blueprint JSON for the following project context:',
    JSON.stringify(payload, null, 2),
    '',
    'Return ONLY raw JSON conforming to:',
    JSON.stringify(BLUEPRINT_OUTPUT_SCHEMA),
  ].join('\n');

  const tagCount = compactDevices.reduce((acc, d) => acc + d.tags.length, 0);

  return {
    systemPrompt,
    userPrompt,
    schema: BLUEPRINT_OUTPUT_SCHEMA,
    stats: {
      deviceCount: compactDevices.length,
      tagCount,
      componentCount: compactComponents.length,
    },
  };
}
