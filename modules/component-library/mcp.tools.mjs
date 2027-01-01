// Declarative MCP tool definitions for the Component Library.
// Strictly delegates to componentService & templateService (Single Source of Truth with REST + RBAC).

/**
 * Create the MCP tool definitions backed by the Component Library service.
 *
 * @param {any} service
 * @param {{ templateService?: any }} [options]
 * @returns {Array<{
 *   name: string,
 *   description: string,
 *   readOnly?: boolean,
 *   inputSchema: Record<string, any>,
 *   execute: (args?: Record<string, any>, ctx?: Record<string, any>) => Promise<any>,
 * }>}
 */
export function createComponentLibraryMcpTools(service, { templateService = null } = {}) {
  const tools = [
    {
      name: 'component_search',
      description: 'Search industrial SCADA components using SQLite FTS5 full-text ranking with optional category, ISA role, and 2D/3D asset filters.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: 'Search query (e.g., "pump", "vfd", "solar inverter", "tank").' },
          category: { type: 'string', description: 'Optional category slug or ID filter.' },
          isaRole: { type: 'string', description: 'Optional ISA role filter (e.g., "pump", "vessel", "valve", "drive").' },
          has3d: { type: 'boolean', description: 'Filter to components that have (or lack) a 3D GLB model.' },
          has2d: { type: 'boolean', description: 'Filter to components that have (or lack) a 2D SVG symbol.' },
          status: { type: 'string', enum: ['active', 'draft', 'archived'], description: 'Optional lifecycle status filter.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 20 },
          offset: { type: 'integer', minimum: 0, default: 0 },
        },
        additionalProperties: false,
      },
      async execute(args = {}) {
        const result = service.searchComponents({
          q: args.q ?? '',
          category: args.category ?? '',
          isaRole: args.isaRole ?? '',
          has3d: args.has3d,
          has2d: args.has2d,
          status: args.status ?? '',
          limit: args.limit ?? 20,
          offset: args.offset ?? 0,
        });
        return { ok: true, ...result };
      },
    },
    {
      name: 'component_get',
      description: 'Fetch a single industrial component by ID or slug, including its 2D/3D asset URLs, connection ports, animatable parts, and UDT tag contracts.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          idOrSlug: { type: 'string', description: 'Component ID (e.g., "cmp-centrifugal-pump") or slug (e.g., "centrifugal-pump").' },
        },
        required: ['idOrSlug'],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const key = args.idOrSlug ?? args.id ?? args.slug;
        const component = service.getComponent(key);
        return { ok: true, component };
      },
    },
    {
      name: 'component_list_categories',
      description: 'List all industrial component library categories with their current component counts.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      async execute() {
        const categories = service.listCategories();
        return { ok: true, categories };
      },
    },
    {
      name: 'component_register',
      description: 'Register a new industrial SCADA component in the library with optional ports, animatable parts, UDT tag contracts, and inline ISA-101 SVG.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Human-readable component name.' },
          slug: { type: 'string', description: 'Optional URL-safe slug (auto-generated from name if omitted).' },
          categorySlug: { type: 'string', description: 'Category slug (e.g., "rotating-equipment", "vessels-tanks", "instrumentation").' },
          isaRole: { type: 'string', description: 'ISA equipment role (e.g., "pump", "valve", "sensor").' },
          description: { type: 'string', description: 'Engineering description of the component.' },
          keywords: { type: 'array', items: { type: 'string' }, description: 'Search keywords for AI discovery.' },
          manufacturer: { type: 'string' },
          modelNumber: { type: 'string' },
          defaultWidth: { type: 'number' },
          defaultHeight: { type: 'number' },
          defaultDepth: { type: 'number' },
          ports: { type: 'array', items: { type: 'object' } },
          parts: { type: 'array', items: { type: 'object' } },
          tagContracts: { type: 'array', items: { type: 'object' } },
          svg: { type: 'string', description: 'Optional inline SVG markup (strictly sanitized and stored on disk).' },
          autoExtract: { type: 'boolean', default: true },
        },
        required: ['name'],
        additionalProperties: false,
      },
      async execute(args = {}, ctx = undefined) {
        const component = service.createComponent(args, ctx);
        return { ok: true, component };
      },
    },
    {
      name: 'component_upload_asset',
      description: 'Upload a 3D (.glb), 2D (.svg), or thumbnail (.png/.jpg/.webp) asset for a component using base64 encoding. Validates/sanitizes and optionally auto-extracts parts and ports.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          idOrSlug: { type: 'string', description: 'Target component ID or slug.' },
          kind: { type: 'string', enum: ['3d', '2d', 'thumb'], description: 'Asset kind.' },
          filename: { type: 'string', description: 'Original filename.' },
          contentBase64: { type: 'string', description: 'Base64-encoded binary or UTF-8 SVG content.' },
          autoExtract: { type: 'boolean', default: true, description: 'Automatically merge extracted PART_* / PORT_* / id="part-*" / data-port="*" metadata.' },
        },
        required: ['idOrSlug', 'kind', 'contentBase64'],
        additionalProperties: false,
      },
      async execute(args = {}, ctx = undefined) {
        const key = args.idOrSlug ?? args.id ?? args.slug;
        const result = service.uploadComponentAsset(
          key,
          {
            kind: args.kind,
            filename: args.filename,
            contentBase64: args.contentBase64,
            autoExtract: args.autoExtract !== false,
          },
          ctx
        );
        return { ok: true, ...result };
      },
    },
    {
      name: 'component_delete',
      description: 'Delete a component from the library (protected against deleting components referenced by active designs unless force=true) and clean up orphaned asset files.',
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          idOrSlug: { type: 'string', description: 'Component ID or slug to delete.' },
          force: { type: 'boolean', default: false, description: 'Force deletion even if referenced in active designs.' },
        },
        required: ['idOrSlug'],
        additionalProperties: false,
      },
      async execute(args = {}, ctx = undefined) {
        const key = args.idOrSlug ?? args.id ?? args.slug;
        const result = await service.deleteComponent(key, { force: args.force === true }, ctx);
        return { ok: true, ...result };
      },
    },
  ];

  if (templateService) {
    tools.push(
      {
        name: 'plant_template_list',
        description: 'List reusable editable industrial SCADA plant templates stored in the Component Library with optional category and search query filters.',
        readOnly: true,
        inputSchema: {
          type: 'object',
          properties: {
            category: { type: 'string', description: 'Optional plant template category filter.' },
            q: { type: 'string', description: 'Optional search substring.' },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 250 },
            offset: { type: 'integer', minimum: 0, default: 0 },
          },
          additionalProperties: false,
        },
        async execute(args = {}) {
          const result = templateService.listTemplates({
            category: args.category ?? '',
            q: args.q ?? '',
            limit: args.limit ?? 250,
            offset: args.offset ?? 0,
          });
          return { ok: true, ...result };
        },
      },
      {
        name: 'plant_template_get',
        description: 'Fetch a complete reusable editable industrial SCADA plant template by ID or slug, including aligned 2D/3D nodes, port connections, and default logic rules.',
        readOnly: true,
        inputSchema: {
          type: 'object',
          properties: {
            idOrSlug: { type: 'string', description: 'Plant template ID (e.g., "tpl-v2-01-oil-and-gas-a01") or slug.' },
          },
          required: ['idOrSlug'],
          additionalProperties: false,
        },
        async execute(args = {}) {
          const key = args.idOrSlug ?? args.id ?? args.slug;
          const template = templateService.getTemplate(key);
          return { ok: true, template };
        },
      }
    );
  }

  return tools;
}
