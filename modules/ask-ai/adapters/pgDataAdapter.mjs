// PostgreSQL 16 DataPort Adapter for Ask AI.
// Connects cleanly to modules/runtime-pg (`ngxAiRepo` + `core_*` + `core_feature_tag_access`)
// using either an injected PG runtime/pool or a dedicated bounded pool (`max: 1..3`, `statement_timeout: 8000ms`).
// Wraps ALL read queries in READ ONLY transactions with bounded statement_timeout.
// Merges live `tagBus` snapshot readings cleanly (updating statusCode, overlaying BAD/DISCONNECTED/STALE,
// never fabricating nowMs timestamps, labelling `source: 'live_bus' | 'historian_last_stored'`).
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import crypto from 'node:crypto';

import { createNgxAiRepo } from '../../runtime-pg/repositories/enterprise/ngxAiRepo.mjs';
import { normalizeQualityLabel } from '../domain/contracts.mjs';
import { AskAiError, assertUuid } from '../domain/errors.mjs';
import { intersectAllowedStrings, intersectAllowedTagIds } from '../domain/policy.mjs';

let _createPgPool = null;
try {
  const pgPoolMod = await import('../../runtime-pg/infrastructure/pgPool.mjs');
  if (typeof pgPoolMod?.createPgPool === 'function') {
    _createPgPool = pgPoolMod.createPgPool;
  }
} catch {
  // Optional: pg driver is not required when Ask AI runs on built-in local SQLite.
  _createPgPool = null;
}

const ASK_AI_MODULE_KEYS = ['mod_ngx_ai', 'ask-ai'];

function toFiniteNumOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function qualityToStatusCode(normQuality) {
  if (normQuality === 'GOOD') return 0;
  if (normQuality === 'UNCERTAIN') return 1073741824;
  return -2147483647;
}

function isLiveFailureQuality(normQuality) {
  return normQuality === 'BAD' || normQuality === 'DISCONNECTED' || normQuality === 'STALE';
}

/**
 * Create a PostgreSQL 16 DataPort adapter.
 *
 * @param {{
 *   pgRuntime?: any,
 *   pgPool?: any,
 *   pgConfig?: Record<string, any> | null,
 *   ngxAiRepo?: any,
 *   secretPort?: any,
 *   tagBus?: any,
 * }} options
 */
export function createPgDataAdapter({
  pgRuntime = null,
  pgPool = null,
  pgConfig = null,
  ngxAiRepo = null,
  secretPort = null,
  tagBus = null,
  tagBusProjectId = null,
} = {}) {
  let pool = pgPool || pgRuntime?.db || null;
  let ownsPool = false;

  if (!pool && pgConfig) {
    if (typeof _createPgPool !== 'function') {
      throw new AskAiError(
        'PG_DRIVER_MISSING',
        'PostgreSQL driver (pg) is not installed on this machine. Run npm install or switch Ask AI to SQLite.',
        503,
      );
    }
    // M2: Strict lower/upper pool bound [1..3] and 8000ms statement timeout
    const requestedMax = Number(pgConfig.max);
    const boundedMax = Number.isInteger(requestedMax) ? Math.max(1, Math.min(requestedMax, 3)) : 3;
    const requestedTimeout = Number(pgConfig.statementTimeoutMs);
    const boundedTimeout =
      Number.isInteger(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : 8000;

    pool = _createPgPool({
      ...pgConfig,
      max: boundedMax,
      statementTimeoutMs: boundedTimeout,
    });
    ownsPool = true;
  }

  if (!pool || typeof pool.query !== 'function') {
    throw new Error('createPgDataAdapter requires pgRuntime, pgPool, or pgConfig.');
  }

  const repo =
    ngxAiRepo ||
    (secretPort
      ? createNgxAiRepo(pool, {
          getEncryptionKey: (ver) => secretPort.getEncryptionKey(ver),
        })
      : pgRuntime?.repos?.ngxAi || createNgxAiRepo(pool));

  // M2: Wrap read queries in READ ONLY transaction with bounded 8000ms statement timeout
  async function runReadOnly(fn) {
    if (typeof pool.withReadOnlyTx === 'function') {
      return pool.withReadOnlyTx(async (client) => {
        await client.query(`SET LOCAL statement_timeout = '8000ms'`);
        return fn(client);
      });
    }
    return fn(pool);
  }

  function getMode() {
    return 'pg';
  }

  async function getProjectMeta(projectId) {
    const pid = assertUuid(projectId, 'projectId');
    return runReadOnly(async (client) => {
      const res = await client.query(
        `
        SELECT id, project_slug, name, timezone
        FROM public.core_projects
        WHERE id = $1
        `,
        [pid],
      );
      const row = res.rows[0];
      if (!row) {
        return { projectId: pid, slug: null, projectName: 'SCADA Project', timezone: 'UTC' };
      }
      return {
        projectId: String(row.id),
        slug: row.project_slug ? String(row.project_slug) : null,
        projectName: row.name ? String(row.name) : 'SCADA Project',
        timezone: row.timezone ? String(row.timezone) : 'UTC',
      };
    });
  }

  async function listAssets(projectId) {
    const pid = assertUuid(projectId, 'projectId');
    return runReadOnly(async (client) => {
      const res = await client.query(
        `
        SELECT id, node_path, name, node_type
        FROM public.core_asset_nodes
        WHERE project_id = $1
          AND deleted_at_ms IS NULL
        ORDER BY node_path ASC, id ASC
        `,
        [pid],
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        nodePath: String(r.node_path),
        name: String(r.name),
        nodeType: String(r.node_type),
      }));
    });
  }

  /**
   * Compute live entitled + RBAC-intersected tag scope for a project & actor.
   * M2 + C3: Returns `allowedTagIds: null` when unrestricted (zero core_feature_tag_access restrictions
   * and zero actor RBAC tag/device restrictions) so 10,000+ tag plants don't ship giant `bigint[]` arrays!
   */
  async function getEntitledScope(projectId, actor = null) {
    const pid = assertUuid(projectId, 'projectId');
    const rbacDeviceIds = intersectAllowedStrings(actor?.allowedDeviceIds, null);
    const rbacTagIds = intersectAllowedTagIds(actor?.allowedTagIds, null);
    const rbacTagKeys = intersectAllowedStrings(actor?.allowedTagKeys, null);
    const hasActorRestriction =
      rbacDeviceIds !== null || rbacTagIds !== null || rbacTagKeys !== null;

    return runReadOnly(async (client) => {
      const accessRes = await client.query(
        `
        SELECT tag_id, allowed
        FROM public.core_feature_tag_access
        WHERE project_id = $1
          AND module_key = ANY($2::text[])
        `,
        [pid, ASK_AI_MODULE_KEYS],
      );

      // Fast unrestricted path (zero feature_tag_access rows + zero RBAC restrictions -> exact SQL COUNT only!)
      if (accessRes.rows.length === 0 && !hasActorRestriction) {
        const countRes = await client.query(
          `
          SELECT COUNT(*)::int AS total_cnt
          FROM public.core_tags t
          JOIN public.core_devices d
            ON d.id = t.device_id
           AND d.project_id = t.project_id
           AND d.deleted_at_ms IS NULL
          WHERE t.project_id = $1
            AND t.deleted_at_ms IS NULL
          `,
          [pid],
        );
        return {
          allowedTagIds: null,
          allowedTagKeys: null,
          allowedDeviceIds: null,
          totalEntitledTagCount: Number(countRes.rows[0]?.total_cnt ?? 0),
          entitlementDigest: 'unrestricted',
        };
      }

      const activeTagsRes = await client.query(
        `
        SELECT t.tag_id, t.tag_key, t.device_id
        FROM public.core_tags t
        JOIN public.core_devices d
          ON d.id = t.device_id
         AND d.project_id = t.project_id
         AND d.deleted_at_ms IS NULL
        WHERE t.project_id = $1
          AND t.deleted_at_ms IS NULL
        ORDER BY t.tag_id ASC
        `,
        [pid],
      );

      const activeTags = activeTagsRes.rows.map((r) => ({
        tagId: Number(r.tag_id),
        tagKey: String(r.tag_key),
        deviceId: String(r.device_id),
      }));

      let entitledTags = activeTags;
      if (accessRes.rows.length > 0) {
        const allowedSet = new Set();
        const deniedSet = new Set();
        for (const row of accessRes.rows) {
          const tid = Number(row.tag_id);
          if (row.allowed === true) allowedSet.add(tid);
          else deniedSet.add(tid);
        }
        // Fail closed unconditionally whenever PG feature tag entitlements exist for Ask AI:
        // if 0 tags are explicitly allowed, return [] (NEVER fall back to !deniedSet).
        entitledTags = activeTags.filter((t) => allowedSet.has(t.tagId) && !deniedSet.has(t.tagId));
      }

      if (rbacDeviceIds !== null) {
        const devSet = new Set(rbacDeviceIds);
        entitledTags = entitledTags.filter((t) => devSet.has(t.deviceId));
      }
      if (rbacTagIds !== null) {
        const idSet = new Set(rbacTagIds);
        entitledTags = entitledTags.filter((t) => idSet.has(t.tagId));
      }
      if (rbacTagKeys !== null) {
        const keySet = new Set(rbacTagKeys);
        entitledTags = entitledTags.filter((t) => keySet.has(t.tagKey));
      }

      const allowedTagIds = entitledTags.map((t) => t.tagId);
      const allowedTagKeys = entitledTags.map((t) => t.tagKey);
      const allowedDeviceIds = [...new Set(entitledTags.map((t) => t.deviceId))];
      const entitlementDigest = crypto
        .createHash('sha256')
        .update([...allowedTagIds].sort((a, b) => a - b).join(','), 'utf8')
        .digest('hex')
        .slice(0, 16);

      return {
        allowedTagIds,
        allowedTagKeys,
        allowedDeviceIds,
        totalEntitledTagCount: allowedTagIds.length,
        entitlementDigest,
      };
    });
  }

  async function getProviderSettings(projectId, opts = {}) {
    return repo.getProviderSettings(projectId, opts);
  }

  async function saveProviderSettings(projectId, { provider, model, apiKey, updatedByUserId, updatedAtMs }) {
    const payload = {
      projectId,
      provider,
      model,
      updatedByUserId,
      updatedAtMs,
    };
    if (apiKey !== undefined) {
      payload.rawSecret = apiKey;
    }
    return repo.saveProviderSettings(payload);
  }

  async function recordTestResult(projectId, opts) {
    return repo.recordTestResult(projectId, opts);
  }

  async function countOtherProjectSettings(projectId) {
    return repo.countOtherProjectSettings(projectId);
  }

  async function listTagKnowledge(projectId, { allowedTagIds = null, search = null, limit = 200, offset = 0 } = {}) {
    return repo.listTagKnowledge(projectId, { allowedTagIds, search, limit, offset });
  }

  async function upsertTagKnowledge(
    projectId,
    { tagId = null, tagKey = null, engineeringNotes = '', operationalContext = '', updatedAtMs = Date.now() } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    let resolvedTagId = tagId;
    let resolvedTagKey = tagKey;

    if (!resolvedTagId && resolvedTagKey) {
      const lookup = await runReadOnly((client) =>
        client.query(
          `
          SELECT t.tag_id, t.tag_key
          FROM public.core_tags t
          JOIN public.core_devices d
            ON d.id = t.device_id
           AND d.project_id = t.project_id
           AND d.deleted_at_ms IS NULL
          WHERE t.project_id = $1
            AND t.tag_key = $2
            AND t.deleted_at_ms IS NULL
          LIMIT 1
          `,
          [pid, resolvedTagKey],
        ),
      );
      if (lookup.rows.length === 0) {
        throw new AskAiError('TAG_NOT_FOUND', `Active tag "${resolvedTagKey}" was not found in this project.`, 404);
      }
      resolvedTagId = Number(lookup.rows[0].tag_id);
      resolvedTagKey = String(lookup.rows[0].tag_key);
    }

    const saved = await repo.upsertTagKnowledge({
      projectId: pid,
      tagId: resolvedTagId,
      engineeringNotes,
      operationalContext,
      updatedAtMs,
    });
    return {
      ...saved,
      tagKey: resolvedTagKey || null,
    };
  }

  async function searchProjectCatalog(
    projectId,
    { query = null, allowedTagIds = null, deviceIds = null, assetNodeIds = null, limit = 500 } = {},
  ) {
    return repo.searchProjectCatalog(projectId, {
      query,
      allowedTagIds,
      deviceIds,
      assetNodeIds,
      limit,
    });
  }

  /**
   * Fetch latest tag readings from PG historian AND merge live `tagBus` readings
   * (strictly constrained to entitled scoped tags):
   * - Updates BOTH `quality` AND `statusCode` (H6)
   * - Always overlays live `BAD` / `DISCONNECTED` / `STALE` failures even when liveTs is null/older (H6)
   * - Never fabricates `nowMs` when live timestamp is missing (`sourceTsMs: null, isStale: true`) (H6)
   * - Supports live_bus readings even if `mod_historian` isn't installed (H6)
   */
  async function queryLatestValues(
    projectId,
    {
      tagIds = null,
      allowedTagIds = null,
      deviceIds = null,
      assetNodeIds = null,
      scopeAll = false,
      staleThresholdMs = 30_000,
      nowMs = Date.now(),
    } = {},
  ) {
    const dbRes = await repo.queryLatestValues(projectId, {
      tagIds,
      allowedTagIds,
      deviceIds,
      assetNodeIds,
      scopeAll,
      staleThresholdMs,
      nowMs,
    });

    const itemsByKey = new Map();
    const items = (dbRes.items || []).map((row) => {
      const labeled = { ...row, source: 'historian_last_stored' };
      itemsByKey.set(labeled.tagKey, labeled);
      return labeled;
    });

    let liveBusMergedCount = 0;

    if (tagBus && typeof tagBus.getLiveSnapshot === 'function') {
      try {
        const busProjectId =
          typeof tagBusProjectId === 'string' && tagBusProjectId.trim()
            ? tagBusProjectId.trim()
            : projectId;
        const snap = tagBus.getLiveSnapshot(busProjectId);
        const liveTags = Array.isArray(snap?.tags) ? snap.tags : [];
        if (liveTags.length > 0) {
          const liveByKey = new Map();
          for (const lt of liveTags) {
            if (lt && typeof lt.tag === 'string' && lt.tag.trim()) {
              liveByKey.set(lt.tag.trim(), lt);
            }
          }

          // 1. Update already-returned DB rows if live bus is fresher OR reports live comm failure
          for (let i = 0; i < items.length; i += 1) {
            const cur = items[i];
            const live = liveByKey.get(cur.tagKey);
            if (!live) continue;
            const normQ = normalizeQualityLabel(live.quality);
            const liveTs =
              live.timestampMs !== null && live.timestampMs !== undefined && Number.isFinite(Number(live.timestampMs))
                ? Math.trunc(Number(live.timestampMs))
                : null;
            const isFresher = liveTs !== null && (cur.sourceTsMs === null || liveTs >= cur.sourceTsMs);
            const isFailureOverlay = isLiveFailureQuality(normQ);

            if (isFresher || isFailureOverlay) {
              items[i] = {
                ...cur,
                valueNum: toFiniteNumOrNull(live.value),
                valueText: live.value === null || live.value === undefined ? null : String(live.value),
                statusCode: qualityToStatusCode(normQ),
                quality: normQ,
                sourceTsMs: liveTs,
                ingestedTsMs: liveTs,
                isStale: normQ === 'STALE' || liveTs === null || nowMs - liveTs > staleThresholdMs,
                source: 'live_bus',
              };
              itemsByKey.set(cur.tagKey, items[i]);
              liveBusMergedCount += 1;
            }
          }

          // 2. Fill entitled scoped tags missing from historian (or when historian isn't installed) if present on live bus
          const emptyDeviceScope = Array.isArray(deviceIds) && deviceIds.length === 0;
          const emptyAssetScope = Array.isArray(assetNodeIds) && assetNodeIds.length === 0;
          const effectiveIds =
            tagIds !== null || allowedTagIds !== null
              ? intersectAllowedTagIds(tagIds, allowedTagIds)
              : null;
          const liveKeysArr = [...liveByKey.keys()].filter((k) => !itemsByKey.has(k));

          if (
            !emptyDeviceScope &&
            !emptyAssetScope &&
            liveKeysArr.length > 0 &&
            (effectiveIds === null || effectiveIds.length > 0)
          ) {
            const metaRows = await runReadOnly(async (client) => {
              const params = [projectId, liveKeysArr];
              const where = [
                't.project_id = $1',
                't.deleted_at_ms IS NULL',
                't.tag_key = ANY($2::text[])',
              ];
              if (effectiveIds !== null) {
                params.push(effectiveIds);
                where.push(`t.tag_id = ANY($${params.length}::bigint[])`);
              }
              if (Array.isArray(deviceIds) && deviceIds.length > 0) {
                params.push(deviceIds);
                where.push(`t.device_id = ANY($${params.length}::uuid[])`);
              }
              if (Array.isArray(assetNodeIds) && assetNodeIds.length > 0) {
                params.push(assetNodeIds);
                const idx = params.length;
                where.push(`(
                  an.id = ANY($${idx}::uuid[])
                  OR EXISTS (
                    SELECT 1 FROM public.core_asset_nodes fan
                    WHERE fan.project_id = $1 AND fan.deleted_at_ms IS NULL
                      AND fan.id = ANY($${idx}::uuid[])
                      AND an.node_path IS NOT NULL
                      AND (an.node_path = fan.node_path OR LEFT(an.node_path, LENGTH(fan.node_path) + 1) = fan.node_path || '/')
                  )
                )`);
              }
              const res = await client.query(
                `
                SELECT
                  t.tag_id, t.tag_key, t.display_name, t.unit, t.data_type,
                  d.id AS device_id, d.device_key, d.display_name AS device_name,
                  an.node_path AS asset_path, an.name AS asset_name
                FROM public.core_tags t
                JOIN public.core_devices d
                  ON d.id = t.device_id AND d.project_id = $1 AND d.deleted_at_ms IS NULL
                LEFT JOIN public.core_asset_nodes an
                  ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
                 AND an.project_id = $1 AND an.deleted_at_ms IS NULL
                WHERE ${where.join(' AND ')}
                `,
                params,
              );
              return res.rows;
            });

            for (const row of metaRows) {
              const key = String(row.tag_key);
              if (itemsByKey.has(key)) continue;
              const live = liveByKey.get(key);
              if (!live) continue;
              const normQ = normalizeQualityLabel(live.quality);
              const liveTs =
                live.timestampMs !== null && live.timestampMs !== undefined && Number.isFinite(Number(live.timestampMs))
                  ? Math.trunc(Number(live.timestampMs))
                  : null;
              const merged = {
                tagId: Number(row.tag_id),
                tagKey: key,
                displayName: String(row.display_name),
                valueNum: toFiniteNumOrNull(live.value),
                valueText: live.value === null || live.value === undefined ? null : String(live.value),
                unit: row.unit ? String(row.unit) : null,
                dataType: String(row.data_type),
                statusCode: qualityToStatusCode(normQ),
                quality: normQ,
                sourceTsMs: liveTs,
                ingestedTsMs: liveTs,
                isStale: normQ === 'STALE' || liveTs === null || nowMs - liveTs > staleThresholdMs,
                deviceId: String(row.device_id),
                deviceKey: String(row.device_key),
                deviceName: String(row.device_name),
                assetPath: row.asset_path ? String(row.asset_path) : null,
                assetName: row.asset_name ? String(row.asset_name) : null,
                source: 'live_bus',
              };
              items.push(merged);
              itemsByKey.set(key, merged);
              liveBusMergedCount += 1;
            }
          }
        }
      } catch {
        // Never allow live tagBus errors to disrupt DB-backed evidence queries.
      }
    }

    const requestedTagCount = dbRes.requestedTagCount ?? items.length;
    const historianInstalled = dbRes.moduleInstalled !== false;
    const liveBusAvailable = liveBusMergedCount > 0;

    return {
      ...dbRes,
      moduleInstalled: historianInstalled || liveBusAvailable,
      historianInstalled,
      liveBusAvailable,
      returnedCount: items.length,
      missingTagCount: Math.max(requestedTagCount - items.length, 0),
      items,
    };
  }

  async function queryHistorySummary(projectId, opts = {}) {
    return repo.queryHistorySummary(projectId, opts);
  }

  async function queryAlarmsSummary(projectId, opts = {}) {
    return repo.queryAlarmsSummary(projectId, opts);
  }

  async function queryDevicesInventory(projectId, opts = {}) {
    return repo.queryDevicesInventory(projectId, opts);
  }

  async function createConversation(projectId, opts = {}) {
    return repo.createConversation({ projectId, ...opts });
  }

  async function getConversation(projectId, conversationId, opts = {}) {
    return repo.getConversation(projectId, conversationId, opts);
  }

  async function listConversations(projectId, opts = {}) {
    return repo.listConversations(projectId, opts);
  }

  async function appendMessage(projectId, input = {}) {
    return repo.appendMessage({ projectId, ...input });
  }

  async function listMessages(projectId, conversationId, opts = {}) {
    return repo.listMessages(conversationId, { projectId, ...opts });
  }

  /**
   * Handover cleanup on PostgreSQL scoped strictly to `projectId`.
   * Probes optional module tables (including `alarm_rules`) via `to_regclass` and sets
   * a 60s local statement timeout inside the cleanup transaction (M7(2)).
   */
  async function cleanRuntimeData(projectId, { mode = 'telemetry', keepNotes } = {}) {
    const pid = assertUuid(projectId, 'projectId');
    const shouldClearNotes = keepNotes !== undefined ? !keepNotes : mode === 'factory';

    const cleared = {
      messages: 0,
      conversations: 0,
      tagKnowledge: 0,
      settings: 0,
      histSamples: 0,
      histRollups1m: 0,
      histRollups1h: 0,
      histRollups1d: 0,
      histQualityGaps: 0,
      alarmEvents: 0,
      alarmActiveState: 0,
      reportRuns: 0,
    };

    const runInTx = async (fn) => {
      if (typeof pool.withTx === 'function') return pool.withTx(fn);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await fn(client);
        await client.query('COMMIT');
        return res;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    };

    await runInTx(async (client) => {
      await client.query(`SET LOCAL statement_timeout = '60000ms'`);

      const tableCheck = await client.query(
        `
        SELECT name, to_regclass(name) IS NOT NULL AS exists
        FROM unnest($1::text[]) AS name
        `,
        [
          [
            'public.ai_messages',
            'public.ai_conversations',
            'public.ai_tag_knowledge',
            'public.ai_provider_settings',
            'public.hist_samples',
            'public.hist_rollups_1m',
            'public.hist_rollups_1h',
            'public.hist_rollups_1d',
            'public.hist_quality_gaps',
            'public.alarm_rules',
            'public.alarm_events',
            'public.alarm_active_state',
            'public.report_runs',
          ],
        ],
      );
      const has = Object.fromEntries(
        tableCheck.rows.map((r) => [String(r.name).replace(/^public\./, ''), Boolean(r.exists)]),
      );

      if (has.ai_messages && has.ai_conversations) {
        const res = await client.query(
          `
          DELETE FROM public.ai_messages
          WHERE conversation_id IN (
            SELECT id FROM public.ai_conversations WHERE project_id = $1
          )
          `,
          [pid],
        );
        cleared.messages = Number(res.rowCount || 0);
      }

      if (has.ai_conversations) {
        const res = await client.query(
          `DELETE FROM public.ai_conversations WHERE project_id = $1`,
          [pid],
        );
        cleared.conversations = Number(res.rowCount || 0);
      }

      if (shouldClearNotes && has.ai_tag_knowledge) {
        const res = await client.query(
          `DELETE FROM public.ai_tag_knowledge WHERE project_id = $1`,
          [pid],
        );
        cleared.tagKnowledge = Number(res.rowCount || 0);
      }

      if (mode === 'factory' && has.ai_provider_settings) {
        const res = await client.query(
          `DELETE FROM public.ai_provider_settings WHERE project_id = $1`,
          [pid],
        );
        cleared.settings = Number(res.rowCount || 0);
      }

      if (has.hist_samples) {
        const res = await client.query(
          `DELETE FROM public.hist_samples WHERE tag_id IN (SELECT tag_id FROM public.core_tags WHERE project_id = $1)`,
          [pid],
        );
        cleared.histSamples = Number(res.rowCount || 0);
      }
      if (has.hist_rollups_1m) {
        const res = await client.query(
          `DELETE FROM public.hist_rollups_1m WHERE tag_id IN (SELECT tag_id FROM public.core_tags WHERE project_id = $1)`,
          [pid],
        );
        cleared.histRollups1m = Number(res.rowCount || 0);
      }
      if (has.hist_rollups_1h) {
        const res = await client.query(
          `DELETE FROM public.hist_rollups_1h WHERE tag_id IN (SELECT tag_id FROM public.core_tags WHERE project_id = $1)`,
          [pid],
        );
        cleared.histRollups1h = Number(res.rowCount || 0);
      }
      if (has.hist_rollups_1d) {
        const res = await client.query(
          `DELETE FROM public.hist_rollups_1d WHERE tag_id IN (SELECT tag_id FROM public.core_tags WHERE project_id = $1)`,
          [pid],
        );
        cleared.histRollups1d = Number(res.rowCount || 0);
      }
      if (has.hist_quality_gaps) {
        const res = await client.query(
          `DELETE FROM public.hist_quality_gaps WHERE project_id = $1`,
          [pid],
        );
        cleared.histQualityGaps = Number(res.rowCount || 0);
      }

      if (has.alarm_active_state && has.alarm_rules) {
        const res = await client.query(
          `DELETE FROM public.alarm_active_state WHERE rule_id IN (SELECT id FROM public.alarm_rules WHERE project_id = $1)`,
          [pid],
        );
        cleared.alarmActiveState = Number(res.rowCount || 0);
      }
      if (has.alarm_events) {
        const res = await client.query(
          `DELETE FROM public.alarm_events WHERE project_id = $1`,
          [pid],
        );
        cleared.alarmEvents = Number(res.rowCount || 0);
      }

      if (has.report_runs) {
        const res = await client.query(
          `DELETE FROM public.report_runs WHERE project_id = $1`,
          [pid],
        );
        cleared.reportRuns = Number(res.rowCount || 0);
      }
    });

    return { mode, cleared };
  }

  async function close() {
    if (ownsPool && typeof pool.close === 'function') {
      await pool.close();
    }
  }

  return {
    getMode,
    getProjectMeta,
    listAssets,
    getEntitledScope,
    getProviderSettings,
    saveProviderSettings,
    recordTestResult,
    countOtherProjectSettings,
    listTagKnowledge,
    upsertTagKnowledge,
    searchProjectCatalog,
    queryLatestValues,
    queryHistorySummary,
    queryAlarmsSummary,
    queryDevicesInventory,
    createConversation,
    getConversation,
    listConversations,
    appendMessage,
    listMessages,
    cleanRuntimeData,
    close,
  };
}
