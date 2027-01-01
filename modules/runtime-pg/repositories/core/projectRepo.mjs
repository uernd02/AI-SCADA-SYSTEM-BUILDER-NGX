// PostgreSQL 16 repository for core_projects and core_app_branding.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

function mapProjectRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectSlug: String(row.project_slug),
    name: String(row.name),
    projectType: String(row.project_type),
    timezone: String(row.timezone),
    tagLimit: row.tag_limit !== null && row.tag_limit !== undefined ? Number(row.tag_limit) : null,
    revision: Number(row.revision),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapBrandingRow(row) {
  if (!row) return null;
  return {
    projectId: String(row.project_id),
    appTitle: row.app_title !== null && row.app_title !== undefined ? String(row.app_title) : null,
    logoSha256: row.logo_sha256 !== null && row.logo_sha256 !== undefined ? String(row.logo_sha256) : null,
    logoMimeType: row.logo_mime_type !== null && row.logo_mime_type !== undefined ? String(row.logo_mime_type) : null,
    themeJson: row.theme_json && typeof row.theme_json === 'object' ? row.theme_json : {},
    updatedAtMs: Number(row.updated_at_ms),
  };
}

/**
 * Create Core Project & App Branding repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createProjectRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createProjectRepo requires a pgPool adapter with query().');
  }

  async function upsertProject(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('upsertProject requires a project payload object.');
    }
    const explicitId = input.id ? String(input.id).trim() : null;
    const id = explicitId || randomUUID();
    const projectSlug = String(input.projectSlug ?? input.project_slug ?? '').trim();
    const name = String(input.name ?? '').trim();
    if (!projectSlug) throw new Error('upsertProject requires projectSlug.');
    if (!name) throw new Error('upsertProject requires name.');

    const projectType = String(input.projectType ?? input.project_type ?? 'industrial').trim() || 'industrial';
    const timezone = String(input.timezone ?? 'UTC').trim() || 'UTC';
    const rawTagLimit = input.tagLimit !== undefined ? input.tagLimit : input.tag_limit;
    const tagLimit = rawTagLimit === null || rawTagLimit === undefined ? null : Number(rawTagLimit);
    const revision = input.revision !== undefined ? Number(input.revision) : 1;
    const nowMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());
    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? nowMs);

    const sql = explicitId
      ? `
        INSERT INTO core_projects (
          id, project_slug, name, project_type, timezone,
          tag_limit, revision, created_at_ms, updated_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO UPDATE SET
          project_slug = EXCLUDED.project_slug,
          name = EXCLUDED.name,
          project_type = EXCLUDED.project_type,
          timezone = EXCLUDED.timezone,
          tag_limit = EXCLUDED.tag_limit,
          revision = core_projects.revision + 1,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING *
      `
      : `
        INSERT INTO core_projects (
          id, project_slug, name, project_type, timezone,
          tag_limit, revision, created_at_ms, updated_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (project_slug) DO UPDATE SET
          name = EXCLUDED.name,
          project_type = EXCLUDED.project_type,
          timezone = EXCLUDED.timezone,
          tag_limit = EXCLUDED.tag_limit,
          revision = core_projects.revision + 1,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING *
      `;

    const res = await db.query(sql, [
      id,
      projectSlug,
      name,
      projectType,
      timezone,
      tagLimit,
      revision,
      createdAtMs,
      nowMs,
    ]);
    return mapProjectRow(res.rows[0]);
  }

  async function getProjectById(projectId) {
    if (!projectId) return null;
    const res = await db.query(
      `SELECT * FROM core_projects WHERE id = $1`,
      [String(projectId)],
    );
    return mapProjectRow(res.rows[0]);
  }

  async function getProjectBySlug(projectSlug) {
    const slug = String(projectSlug ?? '').trim();
    if (!slug) return null;
    const res = await db.query(
      `SELECT * FROM core_projects WHERE project_slug = $1`,
      [slug],
    );
    return mapProjectRow(res.rows[0]);
  }

  async function upsertBranding(projectIdOrInput, brandingArg) {
    const isSingleObj =
      projectIdOrInput && typeof projectIdOrInput === 'object' && brandingArg === undefined;
    const projectId = String(
      isSingleObj
        ? (projectIdOrInput.projectId ?? projectIdOrInput.project_id ?? '')
        : (projectIdOrInput ?? ''),
    ).trim();
    const payload = isSingleObj ? projectIdOrInput : (brandingArg || {});

    if (!projectId) {
      throw new Error('upsertBranding requires projectId.');
    }

    const appTitleRaw = payload.appTitle !== undefined ? payload.appTitle : payload.app_title;
    const logoSha256Raw = payload.logoSha256 !== undefined ? payload.logoSha256 : payload.logo_sha256;
    const logoMimeRaw = payload.logoMimeType !== undefined ? payload.logoMimeType : payload.logo_mime_type;
    const themeRaw = payload.themeJson !== undefined ? payload.themeJson : payload.theme_json;
    const updatedAtMs = Number(payload.updatedAtMs ?? payload.updated_at_ms ?? Date.now());

    const appTitle = appTitleRaw === undefined || appTitleRaw === null ? null : String(appTitleRaw);
    const logoSha256 = logoSha256Raw === undefined || logoSha256Raw === null ? null : String(logoSha256Raw);
    const logoMimeType = logoMimeRaw === undefined || logoMimeRaw === null ? null : String(logoMimeRaw);
    const themeJson = JSON.stringify(
      themeRaw && typeof themeRaw === 'object' ? themeRaw : {},
    );

    const res = await db.query(
      `
      INSERT INTO core_app_branding (
        project_id, app_title, logo_sha256, logo_mime_type, theme_json, updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
      ON CONFLICT (project_id) DO UPDATE SET
        app_title = EXCLUDED.app_title,
        logo_sha256 = EXCLUDED.logo_sha256,
        logo_mime_type = EXCLUDED.logo_mime_type,
        theme_json = EXCLUDED.theme_json,
        updated_at_ms = EXCLUDED.updated_at_ms
      RETURNING *
      `,
      [projectId, appTitle, logoSha256, logoMimeType, themeJson, updatedAtMs],
    );
    return mapBrandingRow(res.rows[0]);
  }

  async function getBranding(projectId) {
    if (!projectId) return null;
    const res = await db.query(
      `SELECT * FROM core_app_branding WHERE project_id = $1`,
      [String(projectId)],
    );
    return mapBrandingRow(res.rows[0]);
  }

  return {
    upsertProject,
    getProjectById,
    getProjectBySlug,
    upsertBranding,
    getBranding,
  };
}
