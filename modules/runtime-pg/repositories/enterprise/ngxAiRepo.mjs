// PostgreSQL 16 NGX AI Assistant & Tag Knowledge repository for mod_ngx_ai:
// ai_provider_settings, ai_tag_knowledge, ai_conversations, ai_messages.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.
// Encrypts provider secrets with AES-256-GCM before storage and NEVER returns
// raw or decrypted secrets by default.
// Zero sideways imports across optional module repositories; optional tables
// (mod_historian, mod_alarms) are probed via to_regclass() + core_installed_modules
// inside READ ONLY transactions so mod_ngx_ai degrades cleanly when absent or disabled.

import { ALARM_PRIORITIES } from '../../domain/constants.mjs';
import {
  decryptSecret,
  deriveKeyFromSecret,
  encryptSecret,
  generateUuidV7,
} from '../../domain/security.mjs';
import { ValidationError } from '../../domain/validators.mjs';

const VALID_MESSAGE_ROLES = new Set(['user', 'assistant', 'tool']);
const VALID_ALARM_PRIORITIES = new Set(ALARM_PRIORITIES);
const DEFAULT_ENCRYPTION_ALG = 'aes-256-gcm';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
const LATEST_HOT_LOOKBACK_MIN_MS = 24 * 60 * 60 * 1000;

const MAX_RAW_QUERY_LEN = 2000;
const MAX_LEXEME_LEN = 64;
const MAX_QUERY_TOKENS = 32;
const MAX_UNICODE_ILIKE_TOKENS = 10;
const MAX_QUERY_LIMIT = 5000;
const DEFAULT_MESSAGE_LIMIT = 200;
const MAX_MESSAGE_LIMIT = 1000;
const DEFAULT_CONVERSATION_LIMIT = 200;
const MAX_CONVERSATION_LIMIT = 1000;
const MAX_TEST_MESSAGE_LEN = 500;

// Strict PostgreSQL `default` text-search parser safe character classes:
// excludes \p{No} (², ³, ₂, ½, ①), \p{Nl}, \p{Lm}, and all punctuation/operators.
const PG_WORD_SEGMENT_RE =
  /[\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}][\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}\p{Mn}\p{Mc}_./-]*/gu;
const PG_SAFE_LEXEME_EXTRACT_RE =
  /[\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}][\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}\p{Mn}\p{Mc}]*/gu;
const PG_SAFE_LEXEME_FULL_RE =
  /^[\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}][\p{Ll}\p{Lu}\p{Lt}\p{Lo}\p{Nd}\p{Mn}\p{Mc}]*$/u;
const NON_ASCII_RE = /[^\x00-\x7F]/;

const NATURAL_FILLER_WORDS = new Set([
  'what',
  'which',
  'where',
  'when',
  'who',
  'how',
  'why',
  'the',
  'and',
  'for',
  'are',
  'was',
  'were',
  'with',
  'from',
  'this',
  'that',
  'these',
  'those',
  'show',
  'tell',
  'give',
  'please',
  'about',
  'have',
  'has',
  'had',
  'can',
  'could',
  'would',
  'should',
]);

const ROLLUP_SOURCE_TABLES = Object.freeze({
  '1m': { table: 'hist_rollups_1m', bucketMs: 60_000 },
  '1h': { table: 'hist_rollups_1h', bucketMs: 3_600_000 },
  '1d': { table: 'hist_rollups_1d', bucketMs: 86_400_000 },
});

const HISTORY_GROUP_BY_SET = new Set(['tag', 'device', 'asset', 'project']);

const HISTORY_ORDER_BY_CLAUSES = Object.freeze({
  avg_desc: 'avg_val DESC NULLS LAST, group_key ASC',
  avg_asc: 'avg_val ASC NULLS LAST, group_key ASC',
  max_desc: 'max_val DESC NULLS LAST, group_key ASC',
  max_asc: 'max_val ASC NULLS LAST, group_key ASC',
  min_desc: 'min_val DESC NULLS LAST, group_key ASC',
  min_asc: 'min_val ASC NULLS LAST, group_key ASC',
  sum_desc: 'sum_val DESC NULLS LAST, group_key ASC',
  sum_asc: 'sum_val ASC NULLS LAST, group_key ASC',
  sum_of_tag_avg_desc: 'sum_of_tag_avg DESC NULLS LAST, group_key ASC',
  sum_of_tag_avg_asc: 'sum_of_tag_avg ASC NULLS LAST, group_key ASC',
  sum_of_tag_last_desc: 'sum_of_tag_last DESC NULLS LAST, group_key ASC',
  sum_of_tag_last_asc: 'sum_of_tag_last ASC NULLS LAST, group_key ASC',
  samples_desc: 'total_samples DESC, group_key ASC',
  bad_desc: 'bad_samples DESC, group_key ASC',
  key_asc: 'group_key ASC',
  key_desc: 'group_key DESC',
});

const EVIDENCE_DISPATCH_KINDS = new Set(['latest', 'history', 'alarms', 'devices']);

function toOptionalTrimmedString(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function assertUuid(val, field) {
  const s = toOptionalTrimmedString(val);
  if (!s) {
    throw new ValidationError(`${field} is required.`, {
      code: field === 'projectId' ? 'MISSING_PROJECT_ID' : 'MISSING_UUID',
      field,
    });
  }
  if (!UUID_RE.test(s)) {
    throw new ValidationError(`${field} must be a valid UUID.`, {
      code: 'INVALID_UUID',
      field,
    });
  }
  return s;
}

function toOptionalUuid(val, field) {
  const s = toOptionalTrimmedString(val);
  if (!s) return null;
  if (!UUID_RE.test(s)) {
    throw new ValidationError(`${field} must be a valid UUID.`, {
      code: 'INVALID_UUID',
      field,
    });
  }
  return s;
}

function toNullableNonNegativeInt(val, field) {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0) {
    throw new ValidationError(`${field} must be a non-negative integer.`, {
      code: 'INVALID_INTEGER',
      field,
    });
  }
  return num;
}

function assertBoundedLimit(val, field, maxLimit = MAX_QUERY_LIMIT) {
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError(`${field} must be a positive integer.`, {
      code: 'INVALID_LIMIT',
      field,
    });
  }
  return Math.min(num, maxLimit);
}

function assertPositiveInt(val, field) {
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError(`${field} must be a positive integer.`, {
      code: 'INVALID_INTEGER',
      field,
    });
  }
  return num;
}

function assertNonNegativeInt(val, field) {
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0) {
    throw new ValidationError(`${field} must be a non-negative integer.`, {
      code: 'INVALID_INTEGER',
      field,
    });
  }
  return num;
}

function assertFiniteMs(val, field) {
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw new ValidationError(`${field} must be a finite epoch millisecond number.`, {
      code: 'INVALID_TIMESTAMP',
      field,
    });
  }
  return Math.trunc(num);
}

function normalizeJsonValue(val, defaultVal, field) {
  if (val === undefined || val === null) {
    return defaultVal;
  }
  if (typeof val !== 'object') {
    throw new ValidationError(`${field} must be a JSON object or array.`, {
      code: 'INVALID_JSON_VALUE',
      field,
    });
  }
  return val;
}

function normalizeOptionalTagIdList(raw, field = 'allowedTagIds') {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${field} must be an array of positive integer tag IDs or null.`, {
      code: 'INVALID_TAG_IDS',
      field,
    });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = Number(item);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError(`${field} must contain only positive integer tag IDs.`, {
        code: 'INVALID_TAG_ID',
        field,
      });
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function resolveOwnerFilter(obj) {
  if (!obj || typeof obj !== 'object') return { active: false, value: undefined };
  const hasCamel = Object.prototype.hasOwnProperty.call(obj, 'ownerUserId');
  const hasSnake = Object.prototype.hasOwnProperty.call(obj, 'owner_user_id');
  if (!hasCamel && !hasSnake) return { active: false, value: undefined };
  const raw = hasCamel ? obj.ownerUserId : obj.owner_user_id;
  if (raw === undefined) return { active: false, value: undefined };
  if (raw === null) return { active: true, value: null };
  return { active: true, value: assertUuid(raw, 'ownerUserId') };
}

function buildAssetSubtreeSql(anAlias, projectParamSql, assetParamSql) {
  return `(
    ${anAlias}.id = ANY(${assetParamSql}::uuid[])
    OR EXISTS (
      SELECT 1
      FROM public.core_asset_nodes filter_an
      WHERE filter_an.project_id = ${projectParamSql}
        AND filter_an.deleted_at_ms IS NULL
        AND filter_an.id = ANY(${assetParamSql}::uuid[])
        AND ${anAlias}.node_path IS NOT NULL
        AND (
          ${anAlias}.node_path = filter_an.node_path
          OR LEFT(${anAlias}.node_path, LENGTH(filter_an.node_path) + 1) = filter_an.node_path || '/'
        )
    )
  )`;
}

/**
 * Validates and normalizes evidence scope filters (`tagIds`, `allowedTagIds`, `deviceIds`, `assetNodeIds`, `scopeAll`).
 * Preserves fail-closed contract: throws `MISSING_TAG_IDS` if no scope selector is provided.
 */
function resolveEvidenceScopeInput({
  tagIds,
  allowedTagIds,
  deviceIds = null,
  assetNodeIds = null,
  scopeAll = false,
} = {}) {
  const hasTagIds = tagIds !== undefined && tagIds !== null;
  const hasAllowed = allowedTagIds !== undefined && allowedTagIds !== null;
  const normDeviceIds = normalizeOptionalUuidList(deviceIds, 'deviceIds');
  const normAssetNodeIds = normalizeOptionalUuidList(assetNodeIds, 'assetNodeIds');
  const hasSqlScope = Boolean(scopeAll === true || normDeviceIds !== null || normAssetNodeIds !== null);

  if (!hasTagIds && !hasAllowed && !hasSqlScope) {
    throw new ValidationError(
      'tagIds or allowedTagIds must be provided as an array of entitled positive integer tag IDs.',
      { code: 'MISSING_TAG_IDS', field: 'tagIds' },
    );
  }

  const entitledTagIds =
    hasTagIds || hasAllowed ? resolveEntitledTagIds({ tagIds, allowedTagIds }) : null;
  const empty =
    (entitledTagIds !== null && entitledTagIds.length === 0) ||
    (normDeviceIds !== null && normDeviceIds.length === 0) ||
    (normAssetNodeIds !== null && normAssetNodeIds.length === 0);

  return {
    entitledTagIds,
    deviceIds: normDeviceIds,
    assetNodeIds: normAssetNodeIds,
    scopeAll: Boolean(scopeAll),
    empty,
  };
}

/**
 * Appends parameterized SQL tag/device/asset predicates against `(t, an)` to `params`/`where`.
 */
function appendSqlTagScope(params, where, scope, { tagAlias = 't', assetAlias = 'an', projectParamSql = '$1' } = {}) {
  if (scope.entitledTagIds !== null) {
    params.push(scope.entitledTagIds);
    where.push(`${tagAlias}.tag_id = ANY($${params.length}::bigint[])`);
  }
  if (scope.deviceIds !== null) {
    params.push(scope.deviceIds);
    where.push(`${tagAlias}.device_id = ANY($${params.length}::uuid[])`);
  }
  if (scope.assetNodeIds !== null) {
    params.push(scope.assetNodeIds);
    where.push(buildAssetSubtreeSql(assetAlias, projectParamSql, `$${params.length}`));
  }
}

async function countScopedTagsSql(client, pid, scope) {
  if (scope.empty) return 0;
  if (scope.entitledTagIds !== null && scope.deviceIds === null && scope.assetNodeIds === null) {
    return scope.entitledTagIds.length;
  }
  const params = [pid];
  const where = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];
  appendSqlTagScope(params, where, scope);
  const res = await client.query(
    `
    SELECT COUNT(*)::int AS cnt
    FROM public.core_tags t
    JOIN public.core_devices d
      ON d.id = t.device_id
     AND d.project_id = $1
     AND d.deleted_at_ms IS NULL
    LEFT JOIN public.core_asset_nodes an
      ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
     AND an.project_id = $1
     AND an.deleted_at_ms IS NULL
    WHERE ${where.join(' AND ')}
    `,
    params,
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

/**
 * Enforces strict entitlement ceiling `tagIds ∩ allowedTagIds`.
 * - If BOTH `tagIds` and `allowedTagIds` are provided: returns strict intersection.
 * - If only one is provided: normalizes and returns it.
 * - If neither is provided: fails closed with ValidationError.
 */
function resolveEntitledTagIds({ tagIds, allowedTagIds } = {}) {
  const hasTagIds = tagIds !== undefined && tagIds !== null;
  const hasAllowed = allowedTagIds !== undefined && allowedTagIds !== null;

  if (!hasTagIds && !hasAllowed) {
    throw new ValidationError(
      'tagIds or allowedTagIds must be provided as an array of entitled positive integer tag IDs.',
      { code: 'MISSING_TAG_IDS', field: 'tagIds' },
    );
  }

  const normTagIds = hasTagIds ? normalizeOptionalTagIdList(tagIds, 'tagIds') : null;
  const normAllowed = hasAllowed
    ? normalizeOptionalTagIdList(allowedTagIds, 'allowedTagIds')
    : null;

  if (normTagIds && normAllowed) {
    if (normTagIds.length === 0 || normAllowed.length === 0) return [];
    const allowedSet = new Set(normAllowed);
    return normTagIds.filter((id) => allowedSet.has(id));
  }

  return normTagIds ?? normAllowed ?? [];
}

function normalizeOptionalUuidList(raw, field) {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${field} must be an array of UUID strings or null.`, {
      code: 'INVALID_ID_LIST',
      field,
    });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = assertUuid(item, field);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function escapeLikePattern(text) {
  return String(text).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Classifies a PostgreSQL INT32-safe OPC-UA status code into GOOD / UNCERTAIN / BAD.
 * Aligned with historian rollup semantics:
 * - statusCode < 0   -> 'BAD'
 * - statusCode > 0   -> 'UNCERTAIN' (e.g., 1073741824 UNCERTAIN_LAST_USABLE)
 * - statusCode === 0 -> 'GOOD'
 */
export function classifyOpcUaQuality(statusCode) {
  const code = Number(statusCode ?? 0);
  if (code < 0) return 'BAD';
  if (code > 0) return 'UNCERTAIN';
  return 'GOOD';
}

function boundRawSearchInput(text) {
  const raw = toOptionalTrimmedString(text);
  if (!raw) return null;
  return raw.slice(0, MAX_RAW_QUERY_LEN);
}

function normalizeSearchInput(text) {
  const raw = boundRawSearchInput(text);
  if (!raw) return null;
  return raw.normalize('NFKC');
}

function extractSafeLexemes(str) {
  const matches = String(str).match(PG_SAFE_LEXEME_EXTRACT_RE) || [];
  const out = [];
  for (const m of matches) {
    const lex = m.toLowerCase().slice(0, MAX_LEXEME_LEN);
    if (lex && PG_SAFE_LEXEME_FULL_RE.test(lex)) {
      out.push(lex);
    }
  }
  return out;
}

function splitCamelAndExtract(part) {
  const camelExpanded = String(part)
    .replace(/([\p{Ll}\p{Nd}])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2');
  return extractSafeLexemes(camelExpanded);
}

/**
 * Pure helper that tokenizes industrial SCADA queries across:
 * - NFKC Unicode normalization (`CO₂` -> `co2`, `m³` -> `m3`, `½` -> `1`, `2`)
 * - camelCase (`BoilerTempIn` -> `boiler`, `temp`, `in`, `boilertempin`)
 * - underscores/hyphens/dots/slashes (`EM01_KW_TOTAL` -> `em01`, `kw`, `total`, `em01_kw_total`)
 * - compact hyphenated equipment codes (`EM-01` -> `em`, `01`, `em_01`, `em01`)
 * - Unicode / Bengali / alphanumeric scripts (preserves `\p{Mn}`, `\p{Mc}`).
 * Strips all PostgreSQL tsquery/SQL metacharacters and enforces bounded input/token lengths.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeIndustrialQuery(text) {
  const normalized = normalizeSearchInput(text);
  if (!normalized) return [];

  const tokens = [];
  const seen = new Set();

  function addToken(tok) {
    if (!tok) return;
    const cleaned = String(tok).toLowerCase().slice(0, MAX_LEXEME_LEN);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    tokens.push(cleaned);
  }

  const segments = normalized.match(PG_WORD_SEGMENT_RE) || [];
  for (const seg of segments) {
    const hasSeparator = /[_./-]/.test(seg);
    const parts = seg.split(/[_./-]+/).filter(Boolean);

    for (const part of parts) {
      const subTokens = splitCamelAndExtract(part);
      for (const sub of subTokens) {
        addToken(sub);
      }

      if (subTokens.length > 1) {
        const joined = subTokens.join('');
        if (joined.length >= 2) {
          addToken(joined);
        }
      }
    }

    if (hasSeparator && parts.length > 1) {
      const cleanParts = parts.flatMap((p) => extractSafeLexemes(p));
      if (cleanParts.length > 1) {
        addToken(cleanParts.join('_'));
        // Compact form for short equipment codes like EM-01 -> em01, VFD-03 -> vfd03
        if (cleanParts.length === 2 && cleanParts[0].length <= 6 && /^\d+$/.test(cleanParts[1])) {
          addToken(cleanParts.join(''));
        }
      }
    }
  }

  return tokens.slice(0, MAX_QUERY_TOKENS);
}

/**
 * Builds a strictly sanitized, injection-proof PostgreSQL `to_tsquery('simple', ...)`
 * expression from industrial query text or pre-tokenized terms.
 * - Single compound identifier like `VFD03_M5` or `EM01_KW_TOTAL` ANDs its parts
 *   (`(vfd03:* & m5:*)`) so short sub-tokens like `m5` do NOT cause false matches on `PM5320`.
 * - Multi-word queries OR across independent words so partial natural-language matches succeed.
 * - Applies prefix matching (`:*`) on lexemes >= 2 chars.
 *
 * @param {string | string[]} textOrTokens
 * @returns {string | null}
 */
export function buildIndustrialTsQuery(textOrTokens) {
  function fmtLex(lex) {
    return lex.length >= 2 ? `${lex}:*` : lex;
  }

  if (Array.isArray(textOrTokens)) {
    const safeLexemes = [];
    const seen = new Set();
    for (const tok of textOrTokens) {
      for (const piece of String(tok).normalize('NFKC').split('_')) {
        for (const lex of extractSafeLexemes(piece)) {
          if (!seen.has(lex)) {
            seen.add(lex);
            safeLexemes.push(lex);
          }
        }
      }
    }
    if (safeLexemes.length === 0) return null;
    const meaningful = safeLexemes.filter((t) => !NATURAL_FILLER_WORDS.has(t));
    const selected = (meaningful.length > 0 ? meaningful : safeLexemes).slice(0, MAX_QUERY_TOKENS);
    return selected.map(fmtLex).join(' | ');
  }

  const normalized = normalizeSearchInput(textOrTokens);
  if (!normalized) return null;

  const segments = normalized.match(PG_WORD_SEGMENT_RE) || [];
  if (segments.length === 0) return null;

  const rawClauses = [];
  let tokenBudget = MAX_QUERY_TOKENS;

  for (const seg of segments) {
    if (tokenBudget <= 0) break;
    const hasSeparator = /[_./-]/.test(seg);
    const parts = seg.split(/[_./-]+/).filter(Boolean);

    if (hasSeparator && parts.length > 1) {
      const andLexemes = [];
      const localSeen = new Set();
      for (const p of parts) {
        for (const sub of splitCamelAndExtract(p)) {
          if (!localSeen.has(sub)) {
            localSeen.add(sub);
            andLexemes.push(sub);
          }
        }
      }
      if (andLexemes.length === 0) continue;

      const bounded = andLexemes.slice(0, Math.min(andLexemes.length, tokenBudget));
      tokenBudget -= bounded.length;

      const andExpr =
        bounded.length > 1 ? `(${bounded.map(fmtLex).join(' & ')})` : fmtLex(bounded[0]);

      // Also support compact equipment code match (e.g. EM-01 -> (em:* & 01:*) | em01:*)
      const cleanParts = parts.flatMap((p) => extractSafeLexemes(p));
      if (
        cleanParts.length === 2 &&
        cleanParts[0].length <= 6 &&
        /^\d+$/.test(cleanParts[1]) &&
        tokenBudget > 0
      ) {
        const compact = cleanParts.join('').slice(0, MAX_LEXEME_LEN);
        if (PG_SAFE_LEXEME_FULL_RE.test(compact)) {
          tokenBudget -= 1;
          rawClauses.push({
            expr: `(${andExpr} | ${fmtLex(compact)})`,
            isFiller: false,
          });
          continue;
        }
      }

      rawClauses.push({ expr: andExpr, isFiller: false });
      continue;
    }

    // Single non-separated segment (may be camelCase like BoilerTempIn or plain word)
    const subTokens = splitCamelAndExtract(seg);
    if (subTokens.length === 0) continue;

    if (subTokens.length === 1) {
      const lex = subTokens[0];
      tokenBudget -= 1;
      rawClauses.push({
        expr: fmtLex(lex),
        isFiller: NATURAL_FILLER_WORDS.has(lex),
      });
    } else {
      const bounded = subTokens.slice(0, Math.min(subTokens.length, tokenBudget));
      tokenBudget -= bounded.length;
      const joined = subTokens.join('').slice(0, MAX_LEXEME_LEN);
      const andExpr = `(${bounded.map(fmtLex).join(' & ')})`;
      if (joined.length >= 2 && PG_SAFE_LEXEME_FULL_RE.test(joined) && tokenBudget > 0) {
        tokenBudget -= 1;
        rawClauses.push({
          expr: `(${andExpr} | ${fmtLex(joined)})`,
          isFiller: false,
        });
      } else {
        rawClauses.push({ expr: andExpr, isFiller: false });
      }
    }
  }

  if (rawClauses.length === 0) return null;

  const meaningful = rawClauses.filter((c) => !c.isFiller);
  const chosen = meaningful.length > 0 ? meaningful : rawClauses;

  const deduped = [];
  const seenExpr = new Set();
  for (const c of chosen) {
    if (!seenExpr.has(c.expr)) {
      seenExpr.add(c.expr);
      deduped.push(c.expr);
    }
  }

  return deduped.join(' | ');
}

/**
 * Extracts bounded ILIKE patterns strictly for non-ASCII / Unicode tokens (e.g. Bengali)
 * so C-locale PG instances still match non-Latin scripts without short ASCII substring noise.
 */
function buildUnicodeLikePatterns(tokens, rawText = null) {
  const out = [];
  const seen = new Set();
  const push = (str) => {
    if (!str || str.length < 2 || !NON_ASCII_RE.test(str) || seen.has(str)) return;
    if (out.length >= MAX_UNICODE_ILIKE_TOKENS) return;
    seen.add(str);
    out.push(`%${escapeLikePattern(str)}%`);
  };
  if (typeof rawText === 'string' && rawText) {
    for (const part of rawText.split(/[\s,;|()]+/)) {
      const cleaned = part.trim().slice(0, MAX_LEXEME_LEN);
      if (cleaned) {
        push(cleaned);
        const nfc = cleaned.normalize('NFC');
        if (nfc !== cleaned) push(nfc);
      }
    }
  }
  for (const tok of tokens) {
    push(tok);
    const nfc = tok.normalize('NFC');
    if (nfc !== tok) push(nfc);
  }
  return out;
}

function mapProviderSettingsRow(row, decryptedSecret = undefined) {
  if (!row) return null;
  const mapped = {
    projectId: String(row.project_id),
    provider: String(row.provider),
    model: String(row.model),
    encryptionKeyVersion: Number(row.encryption_key_version),
    encryptionAlg: String(row.encryption_alg),
    hasSecret: Boolean(row.encrypted_secret),
    testOk: row.test_ok === null || row.test_ok === undefined ? null : Boolean(row.test_ok),
    revision: row.revision === null || row.revision === undefined ? 1 : Number(row.revision),
    testedAtMs:
      row.tested_at_ms === null || row.tested_at_ms === undefined
        ? null
        : Number(row.tested_at_ms),
    testMessage: toNullableString(row.test_message),
    updatedByUserId: toNullableString(row.updated_by_user_id),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (decryptedSecret !== undefined) {
    mapped.decryptedSecret = decryptedSecret;
  }
  return mapped;
}

function mapTagKnowledgeRow(row) {
  if (!row) return null;
  const mapped = {
    projectId: String(row.project_id),
    tagId: Number(row.tag_id),
    engineeringNotes: String(row.engineering_notes ?? ''),
    operationalContext: String(row.operational_context ?? ''),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.rank !== undefined && row.rank !== null) {
    mapped.rank = Number(row.rank);
  }
  return mapped;
}

function mapCatalogTagRow(row) {
  if (!row) return null;
  const mapped = {
    projectId: String(row.project_id),
    tagId: Number(row.tag_id),
    tagKey: String(row.tag_key),
    displayName: String(row.display_name),
    dataType: String(row.data_type),
    unit: toNullableString(row.unit),
    accessMode: String(row.access_mode),
    enabled: Boolean(row.tag_enabled),
    deviceId: String(row.device_id),
    deviceKey: String(row.device_key),
    deviceName: String(row.device_name),
    deviceType: toNullableString(row.device_type),
    brand: toNullableString(row.brand),
    model: toNullableString(row.model),
    protocolCode: String(row.protocol_code),
    assetNodeId: toNullableString(row.asset_node_id),
    assetPath: toNullableString(row.asset_path),
    assetName: toNullableString(row.asset_name),
    assetType: toNullableString(row.asset_type),
    engineeringNotes: String(row.engineering_notes ?? ''),
    operationalContext: String(row.operational_context ?? ''),
    hasKnowledge:
      row.knowledge_updated_at_ms !== null && row.knowledge_updated_at_ms !== undefined,
    updatedAtMs:
      row.knowledge_updated_at_ms === null || row.knowledge_updated_at_ms === undefined
        ? null
        : Number(row.knowledge_updated_at_ms),
  };
  if (row.rank !== undefined && row.rank !== null) {
    mapped.rank = Number(row.rank);
  }
  return mapped;
}

function mapConversationRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    ownerUserId: toNullableString(row.owner_user_id),
    title: String(row.title),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapMessageRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    conversationId: String(row.conversation_id),
    executedByUserId: toNullableString(row.executed_by_user_id),
    role: String(row.role),
    content: String(row.content),
    evidenceJson: row.evidence_json ?? [],
    allowedScopeJson: row.allowed_scope_json ?? {},
    modelUsed: toNullableString(row.model_used),
    promptTokens:
      row.prompt_tokens === null || row.prompt_tokens === undefined
        ? null
        : Number(row.prompt_tokens),
    completionTokens:
      row.completion_tokens === null || row.completion_tokens === undefined
        ? null
        : Number(row.completion_tokens),
    latencyMs:
      row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
    createdAtMs: Number(row.created_at_ms),
  };
}

function resolveRollupCandidates(spanMs) {
  if (spanMs < SIX_HOURS_MS) return [];
  if (spanMs < SEVEN_DAYS_MS) return ['1m'];
  if (spanMs <= SIXTY_DAYS_MS) return ['1h', '1m'];
  return ['1d', '1h', '1m'];
}

/**
 * Create NGX AI Assistant & Tag Knowledge repository (`mod_ngx_ai`).
 *
 * @param {{ query: Function, withReadOnlyTx?: Function, withTx?: Function, withClient?: Function, connect?: Function }} db
 * @param {{ getEncryptionKey?: ((keyVersion: number) => Buffer | Uint8Array | string) | Map<number, Buffer | Uint8Array | string> | Buffer | Uint8Array | Record<number, Buffer | Uint8Array | string> }} [options]
 */
export function createNgxAiRepo(db, { getEncryptionKey } = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createNgxAiRepo requires a pgPool adapter with query().');
  }

  function resolveKeyForVersion(keyVersion) {
    if (!getEncryptionKey) {
      throw new Error(
        'getEncryptionKey option is required to encrypt or decrypt AI provider secrets.',
      );
    }

    const rawKey =
      typeof getEncryptionKey === 'function'
        ? getEncryptionKey(keyVersion)
        : getEncryptionKey instanceof Map
          ? getEncryptionKey.get(keyVersion)
          : Buffer.isBuffer(getEncryptionKey) || getEncryptionKey instanceof Uint8Array
            ? getEncryptionKey
            : getEncryptionKey[keyVersion];

    if (!rawKey) {
      throw new Error(`No encryption key available for keyVersion ${keyVersion}.`);
    }

    if (typeof rawKey === 'string') {
      return deriveKeyFromSecret(rawKey);
    }

    return rawKey;
  }

  async function runReadOnlyTx(fn) {
    if (typeof db.withReadOnlyTx === 'function') {
      return db.withReadOnlyTx(async (client) => {
        await client.query(`SET LOCAL statement_timeout = '8000ms'`);
        return fn(client);
      });
    }

    if (typeof db.connect === 'function') {
      const client = await db.connect();
      let txActive = false;
      let releaseErr;
      try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        txActive = true;
        await client.query(`SET LOCAL statement_timeout = '8000ms'`);
        const result = await fn(client);
        await client.query('COMMIT');
        txActive = false;
        return result;
      } catch (err) {
        if (txActive) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackErr) {
            releaseErr = rollbackErr;
          }
        }
        throw err;
      } finally {
        client.release(releaseErr);
      }
    }

    if (typeof db.withClient === 'function') {
      return db.withClient(async (client) => {
        let txActive = false;
        try {
          await client.query('BEGIN TRANSACTION READ ONLY');
          txActive = true;
          await client.query(`SET LOCAL statement_timeout = '8000ms'`);
          const result = await fn(client);
          await client.query('COMMIT');
          txActive = false;
          return result;
        } catch (err) {
          if (txActive) {
            await client.query('ROLLBACK');
          }
          throw err;
        }
      });
    }

    throw new Error(
      'Read-only evidence queries require a pgPool adapter with withReadOnlyTx(), connect(), or withClient().',
    );
  }

  async function runReadOnlyOptional(fn) {
    if (
      typeof db.withReadOnlyTx === 'function' ||
      typeof db.connect === 'function' ||
      typeof db.withClient === 'function'
    ) {
      return runReadOnlyTx(fn);
    }
    return fn(db);
  }

  async function checkTablesExist(client, tableNames) {
    const qualified = tableNames.map((t) => `public.${t}`);
    const res = await client.query(
      `
      SELECT name, to_regclass(name) IS NOT NULL AS exists
      FROM unnest($1::text[]) AS name
      `,
      [qualified],
    );
    const map = {};
    for (const row of res.rows) {
      const shortName = String(row.name).replace(/^public\./, '');
      map[shortName] = Boolean(row.exists);
    }
    return map;
  }

  /**
   * Checks both physical table existence (`to_regclass`) AND logical module status
   * in `core_installed_modules` so soft-disabled modules degrade cleanly (`moduleInstalled: false`).
   */
  async function checkModuleAvailability(client, projectId, moduleKey, requiredTables) {
    const tables = await checkTablesExist(client, requiredTables);
    const missing = requiredTables.filter((t) => !tables[t]);
    if (missing.length > 0) {
      return {
        available: false,
        tables,
        reason: `${moduleKey} is not installed in this project database.`,
      };
    }

    const modRes = await client.query(
      `
      SELECT status
      FROM public.core_installed_modules
      WHERE project_id = $1
        AND module_key = $2
      `,
      [projectId, moduleKey],
    );
    if (modRes.rows.length > 0 && String(modRes.rows[0].status) !== 'ACTIVE') {
      return {
        available: false,
        tables,
        reason: `${moduleKey} is currently ${String(modRes.rows[0].status)} for this project.`,
      };
    }

    return { available: true, tables, reason: null };
  }

  // ---------------------------------------------------------------------------
  // 1. Provider Settings (AES-256-GCM + atomic secret preservation + race guard)
  // ---------------------------------------------------------------------------

  async function saveProviderSettings({
    projectId,
    project_id,
    provider,
    model,
    rawSecret,
    raw_secret,
    keyVersion = 1,
    key_version,
    encryptionKeyVersion,
    encryption_key_version,
    encryptionAlg = DEFAULT_ENCRYPTION_ALG,
    encryption_alg,
    testOk,
    test_ok,
    updatedByUserId,
    updated_by_user_id,
    updatedAtMs,
    updated_at_ms,
  } = {}) {
    const pid = assertUuid(projectId ?? project_id, 'projectId');
    const providerStr = toOptionalTrimmedString(provider);
    const modelStr = toOptionalTrimmedString(model);
    const hasSecretArg = rawSecret !== undefined || raw_secret !== undefined;
    const secretPlaintext = rawSecret !== undefined ? rawSecret : raw_secret;
    const resolvedKeyVersion = Number(
      encryptionKeyVersion ?? encryption_key_version ?? key_version ?? keyVersion ?? 1,
    );
    const resolvedAlg =
      toOptionalTrimmedString(encryptionAlg ?? encryption_alg) || DEFAULT_ENCRYPTION_ALG;

    if (resolvedAlg !== DEFAULT_ENCRYPTION_ALG) {
      throw new ValidationError(
        `Unsupported encryptionAlg "${resolvedAlg}"; expected "${DEFAULT_ENCRYPTION_ALG}".`,
        {
          code: 'UNSUPPORTED_ENCRYPTION_ALG',
          field: 'encryptionAlg',
        },
      );
    }

    const rawTestOk = testOk !== undefined ? testOk : test_ok;
    const initialInsertTestOk =
      rawTestOk === null || rawTestOk === undefined ? null : Boolean(rawTestOk);
    const resolvedUpdatedBy = toOptionalUuid(
      updatedByUserId ?? updated_by_user_id,
      'updatedByUserId',
    );
    const resolvedUpdatedAtMs = assertFiniteMs(
      updatedAtMs ?? updated_at_ms ?? Date.now(),
      'updatedAtMs',
    );

    if (!providerStr || providerStr.length > 40) {
      throw new ValidationError('provider must be a non-empty string up to 40 characters.', {
        code: 'INVALID_PROVIDER',
        field: 'provider',
      });
    }
    if (!modelStr || modelStr.length > 80) {
      throw new ValidationError('model must be a non-empty string up to 80 characters.', {
        code: 'INVALID_MODEL',
        field: 'model',
      });
    }
    if (!Number.isInteger(resolvedKeyVersion) || resolvedKeyVersion < 1) {
      throw new ValidationError('keyVersion must be a positive integer.', {
        code: 'INVALID_KEY_VERSION',
        field: 'keyVersion',
      });
    }
    if (resolvedAlg.length > 32) {
      throw new ValidationError('encryptionAlg must not exceed 32 characters.', {
        code: 'INVALID_ENCRYPTION_ALG',
        field: 'encryptionAlg',
      });
    }

    // Secret-preserving atomic update when rawSecret is omitted (undefined).
    // Strictly requires provider = $2 so a concurrent provider switch can never pair Provider A with Provider B's key!
    if (!hasSecretArg) {
      const updRes = await db.query(
        `
        UPDATE ai_provider_settings
        SET
          model = $3,
          test_ok = NULL,
          revision = ai_provider_settings.revision + 1,
          tested_at_ms = NULL,
          test_message = NULL,
          updated_by_user_id = $4,
          updated_at_ms = $5
        WHERE project_id = $1
          AND provider = $2
        RETURNING *
        `,
        [pid, providerStr, modelStr, resolvedUpdatedBy, resolvedUpdatedAtMs],
      );
      if (updRes.rows.length === 0) {
        throw new ValidationError(
          'rawSecret is required when creating initial AI provider settings or switching AI provider.',
          {
            code: 'MISSING_RAW_SECRET',
            field: 'rawSecret',
          },
        );
      }
      return mapProviderSettingsRow(updRes.rows[0]);
    }

    if (typeof secretPlaintext !== 'string' || secretPlaintext.length === 0) {
      throw new ValidationError('rawSecret must be a non-empty string.', {
        code: 'MISSING_RAW_SECRET',
        field: 'rawSecret',
      });
    }

    const keyBuf = resolveKeyForVersion(resolvedKeyVersion);
    const encryptedSecret = encryptSecret(secretPlaintext, keyBuf, resolvedKeyVersion);

    // On initial INSERT, honor explicit testOk (e.g. backward-compat testOk: true).
    // On conflict UPDATE, ALWAYS invalidate prior test result (test_ok = NULL, tested_at_ms = NULL, test_message = NULL)
    // and increment revision atomically.
    const res = await db.query(
      `
      INSERT INTO ai_provider_settings (
        project_id, provider, model, encrypted_secret,
        encryption_key_version, encryption_alg, test_ok,
        revision, tested_at_ms, test_message, updated_by_user_id,
        updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, NULL, NULL, $8, $9)
      ON CONFLICT (project_id) DO UPDATE SET
        provider = EXCLUDED.provider,
        model = EXCLUDED.model,
        encrypted_secret = EXCLUDED.encrypted_secret,
        encryption_key_version = EXCLUDED.encryption_key_version,
        encryption_alg = EXCLUDED.encryption_alg,
        test_ok = NULL,
        revision = ai_provider_settings.revision + 1,
        tested_at_ms = NULL,
        test_message = NULL,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at_ms = EXCLUDED.updated_at_ms
      RETURNING *
      `,
      [
        pid,
        providerStr,
        modelStr,
        encryptedSecret,
        resolvedKeyVersion,
        resolvedAlg,
        initialInsertTestOk,
        resolvedUpdatedBy,
        resolvedUpdatedAtMs,
      ],
    );

    // NEVER returns raw or decrypted secret on save.
    return mapProviderSettingsRow(res.rows[0]);
  }

  async function recordTestResult(
    projectId,
    {
      revision,
      expectedUpdatedAtMs,
      expected_updated_at_ms,
      testOk,
      test_ok,
      testMessage,
      test_message,
      testedAtMs,
      tested_at_ms,
    } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    const rev = assertPositiveInt(revision, 'revision');
    const rawTestOk = testOk !== undefined ? testOk : test_ok;
    if (rawTestOk === null || rawTestOk === undefined) {
      throw new ValidationError('recordTestResult requires boolean testOk.', {
        code: 'INVALID_TEST_OK',
        field: 'testOk',
      });
    }
    const resolvedTestOk = Boolean(rawTestOk);
    const rawMsg = toNullableString(testMessage !== undefined ? testMessage : test_message);
    const resolvedTestMessage =
      rawMsg === null ? null : rawMsg.slice(0, MAX_TEST_MESSAGE_LEN);
    const resolvedTestedAtMs = assertFiniteMs(
      testedAtMs ?? tested_at_ms ?? Date.now(),
      'testedAtMs',
    );

    const rawExpectedUpd =
      expectedUpdatedAtMs !== undefined ? expectedUpdatedAtMs : expected_updated_at_ms;
    const params = [pid, rev, resolvedTestOk, resolvedTestMessage, resolvedTestedAtMs];
    let abaGuardSql = '';
    if (rawExpectedUpd !== undefined && rawExpectedUpd !== null) {
      params.push(assertFiniteMs(rawExpectedUpd, 'expectedUpdatedAtMs'));
      abaGuardSql = `AND updated_at_ms = $${params.length}`;
    }

    const res = await db.query(
      `
      UPDATE ai_provider_settings
      SET
        test_ok = $3,
        test_message = $4,
        tested_at_ms = $5
      WHERE project_id = $1
        AND revision = $2
        ${abaGuardSql}
      RETURNING *
      `,
      params,
    );

    return res.rows[0] ? mapProviderSettingsRow(res.rows[0]) : null;
  }

  async function clearProviderSettings(projectId) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) {
      return { deleted: false, deletedCount: 0 };
    }

    const res = await db.query(
      `DELETE FROM ai_provider_settings WHERE project_id = $1`,
      [pid],
    );
    const deletedCount = Number(res.rowCount || 0);
    return { deleted: deletedCount > 0, deletedCount };
  }

  async function countOtherProjectSettings(projectId) {
    const pid = assertUuid(projectId, 'projectId');
    const res = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM ai_provider_settings WHERE project_id <> $1`,
      [pid],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async function getProviderSettings(projectId, { includeDecryptedSecret = false } = {}) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) return null;

    const res = await db.query(
      `SELECT * FROM ai_provider_settings WHERE project_id = $1`,
      [pid],
    );
    const row = res.rows[0];
    if (!row) return null;

    if (includeDecryptedSecret === true) {
      const plaintext = decryptSecret(String(row.encrypted_secret), (ver) =>
        resolveKeyForVersion(ver),
      );
      return mapProviderSettingsRow(row, plaintext);
    }

    return mapProviderSettingsRow(row);
  }

  // ---------------------------------------------------------------------------
  // 2. Tag Knowledge & Full-Tag Project Catalog RAG
  // ---------------------------------------------------------------------------

  async function upsertTagKnowledge(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('upsertTagKnowledge requires an input object.', {
        code: 'INVALID_TAG_KNOWLEDGE',
        field: 'input',
      });
    }

    const projectId = assertUuid(input.projectId ?? input.project_id, 'projectId');
    const tagId = Number(input.tagId ?? input.tag_id);
    const engineeringNotes = String(
      input.engineeringNotes ?? input.engineering_notes ?? '',
    );
    const operationalContext = String(
      input.operationalContext ?? input.operational_context ?? '',
    );
    const updatedAtMs = assertFiniteMs(
      input.updatedAtMs ?? input.updated_at_ms ?? Date.now(),
      'updatedAtMs',
    );

    if (!Number.isInteger(tagId) || tagId <= 0) {
      throw new ValidationError('upsertTagKnowledge requires a valid positive integer tagId.', {
        code: 'INVALID_TAG_ID',
        field: 'tagId',
      });
    }

    // Verify tag belongs to projectId and both tag & device are active (M1)
    const res = await db.query(
      `
      INSERT INTO ai_tag_knowledge (
        project_id, tag_id, engineering_notes, operational_context, updated_at_ms
      )
      SELECT t.project_id, t.tag_id, $3, $4, $5
      FROM core_tags t
      JOIN core_devices d
        ON d.id = t.device_id
       AND d.project_id = t.project_id
       AND d.deleted_at_ms IS NULL
      WHERE t.project_id = $1
        AND t.tag_id = $2
        AND t.deleted_at_ms IS NULL
      ON CONFLICT (project_id, tag_id) DO UPDATE SET
        engineering_notes = EXCLUDED.engineering_notes,
        operational_context = EXCLUDED.operational_context,
        updated_at_ms = EXCLUDED.updated_at_ms
      RETURNING *
      `,
      [projectId, tagId, engineeringNotes, operationalContext, updatedAtMs],
    );

    if (res.rows.length === 0) {
      throw new ValidationError('Active tag not found in the specified project.', {
        code: 'TAG_NOT_FOUND',
        field: 'tagId',
      });
    }

    return mapTagKnowledgeRow(res.rows[0]);
  }

  async function clearTagKnowledge(projectId) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) {
      return { deleted: false, deletedCount: 0 };
    }

    const res = await db.query(
      `DELETE FROM ai_tag_knowledge WHERE project_id = $1`,
      [pid],
    );
    const deletedCount = Number(res.rowCount || 0);
    return { deleted: deletedCount > 0, deletedCount };
  }

  async function listTagKnowledge(
    projectId,
    { allowedTagIds = null, search = null, limit = 200, offset = 0 } = {},
  ) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) return { items: [], total: 0 };

    const parsedLimit = assertBoundedLimit(limit, 'limit', MAX_QUERY_LIMIT);
    const parsedOffset = assertNonNegativeInt(offset, 'offset');
    const normalizedAllowed = normalizeOptionalTagIdList(allowedTagIds, 'allowedTagIds');
    if (normalizedAllowed && normalizedAllowed.length === 0) {
      return { items: [], total: 0 };
    }

    const rawSearchStr = boundRawSearchInput(search);
    const searchStr = rawSearchStr ? rawSearchStr.normalize('NFKC') : null;
    const params = [pid];
    const where = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];

    if (normalizedAllowed) {
      params.push(normalizedAllowed);
      where.push(`t.tag_id = ANY($${params.length}::bigint[])`);
    }

    let searchFilterSql = '';
    if (searchStr) {
      const tokens = tokenizeIndustrialQuery(searchStr);
      const tsQuery = buildIndustrialTsQuery(searchStr);
      const rawPattern = `%${escapeLikePattern(rawSearchStr)}%`;
      const nfkcPattern = `%${escapeLikePattern(searchStr)}%`;
      const unicodePatterns = buildUnicodeLikePatterns(tokens, rawSearchStr);

      const searchClauses = [];
      params.push(rawPattern);
      const rawIdx = params.length;
      searchClauses.push(`e.doc_text ILIKE $${rawIdx}`);
      if (nfkcPattern !== rawPattern) {
        params.push(nfkcPattern);
        searchClauses.push(`e.doc_text ILIKE $${params.length}`);
      }

      if (tsQuery) {
        params.push(tsQuery);
        searchClauses.push(`e.search_tsv @@ to_tsquery('simple', $${params.length})`);
      }

      if (unicodePatterns.length > 0) {
        params.push(unicodePatterns);
        searchClauses.push(`e.doc_text ILIKE ANY($${params.length}::text[])`);
      }

      searchFilterSql = `WHERE ${searchClauses.join(' OR ')}`;
    }

    const baseCteSql = `
      WITH scoped AS (
        SELECT
          t.project_id,
          t.tag_id,
          t.tag_key,
          t.display_name,
          t.data_type,
          t.unit,
          t.access_mode,
          t.enabled AS tag_enabled,
          d.id AS device_id,
          d.device_key,
          d.display_name AS device_name,
          d.device_type,
          d.brand,
          d.model,
          d.protocol_code,
          an.id AS asset_node_id,
          an.node_path AS asset_path,
          an.name AS asset_name,
          an.node_type AS asset_type,
          k.engineering_notes,
          k.operational_context,
          k.updated_at_ms AS knowledge_updated_at_ms
          ${
            searchStr
              ? `, concat_ws(
                  ' ',
                  t.tag_key, t.display_name, t.unit, t.data_type,
                  d.device_key, d.display_name, d.device_type, d.brand, d.model, d.protocol_code,
                  an.node_path, an.name, an.node_type,
                  k.engineering_notes, k.operational_context
                ) AS doc_text`
              : ''
          }
        FROM core_tags t
        JOIN core_devices d
          ON d.id = t.device_id
         AND d.project_id = t.project_id
         AND d.deleted_at_ms IS NULL
        LEFT JOIN core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN ai_tag_knowledge k
          ON k.project_id = t.project_id
         AND k.tag_id = t.tag_id
        WHERE ${where.join(' AND ')}
      )
      ${
        searchStr
          ? `, enriched AS (
              SELECT
                s.*,
                to_tsvector(
                  'simple',
                  s.doc_text
                  || ' ' || regexp_replace(s.doc_text, '[_./-]+', ' ', 'g')
                  || ' ' || regexp_replace(s.doc_text, '([a-z0-9])([A-Z])', '\\1 \\2', 'g')
                  || ' ' || regexp_replace(concat_ws(' ', s.tag_key, s.device_key), '[_./-]+', '', 'g')
                ) AS search_tsv
              FROM scoped s
            )`
          : ''
      }
    `;

    const sourceAlias = searchStr ? 'enriched e' : 'scoped e';
    const pageParams = [...params, parsedLimit, parsedOffset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    return runReadOnlyOptional(async (client) => {
      const itemsRes = await client.query(
        `
        ${baseCteSql}
        SELECT
          e.project_id,
          e.tag_id,
          e.tag_key,
          e.display_name,
          e.data_type,
          e.unit,
          e.access_mode,
          e.tag_enabled,
          e.device_id,
          e.device_key,
          e.device_name,
          e.device_type,
          e.brand,
          e.model,
          e.protocol_code,
          e.asset_node_id,
          e.asset_path,
          e.asset_name,
          e.asset_type,
          e.engineering_notes,
          e.operational_context,
          e.knowledge_updated_at_ms,
          COUNT(*) OVER()::int AS total_count
        FROM ${sourceAlias}
        ${searchFilterSql}
        ORDER BY e.device_key ASC, e.tag_key ASC, e.tag_id ASC
        LIMIT $${limitIdx}
        OFFSET $${offsetIdx}
        `,
        pageParams,
      );

      if (itemsRes.rows.length > 0) {
        return {
          items: itemsRes.rows.map(mapCatalogTagRow),
          total: Number(itemsRes.rows[0].total_count),
        };
      }

      // Only when offset > 0 returned an empty page, resolve exact total via COUNT(*).
      if (parsedOffset > 0) {
        const countRes = await client.query(
          `
          ${baseCteSql}
          SELECT COUNT(*)::int AS total
          FROM ${sourceAlias}
          ${searchFilterSql}
          `,
          params,
        );
        return { items: [], total: Number(countRes.rows[0]?.total ?? 0) };
      }

      return { items: [], total: 0 };
    });
  }

  async function searchTagKnowledge(
    projectId,
    queryText,
    { limit = 25, allowedTagIds = null } = {},
  ) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) return [];

    const rawQ = boundRawSearchInput(queryText);
    const q = rawQ ? rawQ.normalize('NFKC') : null;
    if (!q) return [];

    const parsedLimit = assertBoundedLimit(limit, 'limit', MAX_QUERY_LIMIT);
    const normalizedAllowed = normalizeOptionalTagIdList(allowedTagIds, 'allowedTagIds');
    if (normalizedAllowed && normalizedAllowed.length === 0) {
      return [];
    }

    const tokens = tokenizeIndustrialQuery(q);
    const tsQuery = buildIndustrialTsQuery(q);
    const unicodePatterns = buildUnicodeLikePatterns(tokens, rawQ);
    const rawPattern = `%${escapeLikePattern(rawQ)}%`;
    const nfkcPattern = `%${escapeLikePattern(q)}%`;

    const params = [pid];
    const where = ['k.project_id = $1'];

    if (normalizedAllowed) {
      params.push(normalizedAllowed);
      where.push(`k.tag_id = ANY($${params.length}::bigint[])`);
    }

    // Keep exact GIN-indexed expression `idx_ai_tag_knowledge_fts` intact for PG index usage.
    const ginDocExpr = `coalesce(k.engineering_notes, '') || ' ' || coalesce(k.operational_context, '')`;

    const matchClauses = [];
    const rankTerms = [];

    if (tsQuery) {
      params.push(tsQuery);
      const tsqIdx = params.length;
      matchClauses.push(
        `to_tsvector('simple', ${ginDocExpr}) @@ to_tsquery('simple', $${tsqIdx})`,
      );
      rankTerms.push(
        `ts_rank(to_tsvector('simple', ${ginDocExpr}), to_tsquery('simple', $${tsqIdx})) * 20.0`,
      );
    }

    if (unicodePatterns.length > 0) {
      params.push(unicodePatterns);
      const uIdx = params.length;
      matchClauses.push(`(${ginDocExpr}) ILIKE ANY($${uIdx}::text[])`);
      rankTerms.push(
        `CASE WHEN (${ginDocExpr}) ILIKE ANY($${uIdx}::text[]) THEN 10.0 ELSE 0.0 END`,
      );
    }

    // If neither tsQuery nor unicodePatterns matched (e.g., symbol-only query), fall back to rawPattern
    if (matchClauses.length === 0) {
      params.push(rawPattern);
      const rawIdx = params.length;
      matchClauses.push(`(${ginDocExpr}) ILIKE $${rawIdx}`);
      if (nfkcPattern !== rawPattern) {
        params.push(nfkcPattern);
        matchClauses.push(`(${ginDocExpr}) ILIKE $${params.length}`);
      }
      rankTerms.push(`10.0`);
    } else {
      params.push(rawPattern);
      const rawIdx = params.length;
      matchClauses.push(`(${ginDocExpr}) ILIKE $${rawIdx}`);
      rankTerms.push(`CASE WHEN (${ginDocExpr}) ILIKE $${rawIdx} THEN 5.0 ELSE 0.0 END`);
    }

    where.push(`(${matchClauses.join(' OR ')})`);
    params.push(parsedLimit);
    const limitIdx = params.length;

    return runReadOnlyOptional(async (client) => {
      const res = await client.query(
        `
        SELECT
          k.project_id,
          k.tag_id,
          k.engineering_notes,
          k.operational_context,
          k.updated_at_ms,
          (${rankTerms.join(' + ')})::double precision AS rank
        FROM ai_tag_knowledge k
        JOIN core_tags t
          ON t.project_id = k.project_id
         AND t.tag_id = k.tag_id
         AND t.deleted_at_ms IS NULL
        JOIN core_devices d
          ON d.id = t.device_id
         AND d.project_id = k.project_id
         AND d.deleted_at_ms IS NULL
        WHERE ${where.join(' AND ')}
        ORDER BY rank DESC, k.updated_at_ms DESC, k.tag_id ASC
        LIMIT $${limitIdx}
        `,
        params,
      );

      return res.rows.map(mapTagKnowledgeRow);
    });
  }

  async function searchProjectCatalog(
    projectId,
    {
      query = null,
      allowedTagIds = null,
      deviceIds = null,
      assetNodeIds = null,
      limit = 500,
    } = {},
  ) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) {
      return { items: [], totalMatched: 0, totalEntitled: 0 };
    }

    const parsedLimit = assertBoundedLimit(limit, 'limit', MAX_QUERY_LIMIT);
    const normalizedAllowed = normalizeOptionalTagIdList(allowedTagIds, 'allowedTagIds');
    const normalizedDeviceIds = normalizeOptionalUuidList(deviceIds, 'deviceIds');
    const normalizedAssetNodeIds = normalizeOptionalUuidList(assetNodeIds, 'assetNodeIds');

    if (normalizedAllowed && normalizedAllowed.length === 0) {
      return { items: [], totalMatched: 0, totalEntitled: 0 };
    }

    return runReadOnlyOptional(async (client) => {
      // 1. Exact totalEntitled across the project for transparent coverage.
      const entitledParams = [pid];
      const entitledWhere = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];
      if (normalizedAllowed) {
        entitledParams.push(normalizedAllowed);
        entitledWhere.push(`t.tag_id = ANY($${entitledParams.length}::bigint[])`);
      }
      const entitledRes = await client.query(
        `
        SELECT COUNT(*)::int AS total_entitled
        FROM core_tags t
        JOIN core_devices d
          ON d.id = t.device_id
         AND d.project_id = t.project_id
         AND d.deleted_at_ms IS NULL
        WHERE ${entitledWhere.join(' AND ')}
        `,
        entitledParams,
      );
      const totalEntitled = Number(entitledRes.rows[0]?.total_entitled ?? 0);

      if (
        totalEntitled === 0 ||
        (normalizedDeviceIds && normalizedDeviceIds.length === 0) ||
        (normalizedAssetNodeIds && normalizedAssetNodeIds.length === 0)
      ) {
        return { items: [], totalMatched: 0, totalEntitled };
      }

      // 2. Build scoped catalog query across ALL entitled tags (tag + device + effective ISA-95 asset + knowledge).
      const params = [pid];
      const scopeWhere = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];

      if (normalizedAllowed) {
        params.push(normalizedAllowed);
        scopeWhere.push(`t.tag_id = ANY($${params.length}::bigint[])`);
      }
      if (normalizedDeviceIds) {
        params.push(normalizedDeviceIds);
        scopeWhere.push(`t.device_id = ANY($${params.length}::uuid[])`);
      }
      if (normalizedAssetNodeIds) {
        params.push(normalizedAssetNodeIds);
        const assetIdx = params.length;
        // Filter strictly by EFFECTIVE asset (`an`, resolved via COALESCE(t.asset_node_id, d.asset_node_id))
        // using wildcard-free prefix comparison (never LIKE wildcards on `_`/`%`).
        scopeWhere.push(`(
          an.id = ANY($${assetIdx}::uuid[])
          OR EXISTS (
            SELECT 1
            FROM core_asset_nodes filter_an
            WHERE filter_an.project_id = $1
              AND filter_an.deleted_at_ms IS NULL
              AND filter_an.id = ANY($${assetIdx}::uuid[])
              AND an.node_path IS NOT NULL
              AND (
                an.node_path = filter_an.node_path
                OR LEFT(an.node_path, LENGTH(filter_an.node_path) + 1) = filter_an.node_path || '/'
              )
          )
        )`);
      }

      const rawQ = boundRawSearchInput(query);
      const q = rawQ ? rawQ.normalize('NFKC') : null;
      if (!q) {
        params.push(parsedLimit);
        const limitIdx = params.length;
        const res = await client.query(
        `
        SELECT
          t.project_id,
          t.tag_id,
          t.tag_key,
          t.display_name,
          t.data_type,
          t.unit,
          t.access_mode,
          t.enabled AS tag_enabled,
          d.id AS device_id,
          d.device_key,
          d.display_name AS device_name,
          d.device_type,
          d.brand,
          d.model,
          d.protocol_code,
          an.id AS asset_node_id,
          an.node_path AS asset_path,
          an.name AS asset_name,
          an.node_type AS asset_type,
          k.engineering_notes,
          k.operational_context,
          k.updated_at_ms AS knowledge_updated_at_ms,
          1.0::double precision AS rank,
          COUNT(*) OVER()::int AS total_matched
        FROM core_tags t
        JOIN core_devices d
          ON d.id = t.device_id
         AND d.project_id = t.project_id
         AND d.deleted_at_ms IS NULL
        LEFT JOIN core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN ai_tag_knowledge k
          ON k.project_id = t.project_id
         AND k.tag_id = t.tag_id
        WHERE ${scopeWhere.join(' AND ')}
        ORDER BY d.device_key ASC, t.tag_key ASC, t.tag_id ASC
        LIMIT $${limitIdx}
        `,
        params,
      );

      const totalMatched = res.rows.length > 0 ? Number(res.rows[0].total_matched) : 0;
      return {
        items: res.rows.map(mapCatalogTagRow),
        totalMatched,
        totalEntitled,
      };
    }

    const tokens = tokenizeIndustrialQuery(q);
    const tsQuery = buildIndustrialTsQuery(q);
    const unicodePatterns = buildUnicodeLikePatterns(tokens, rawQ);
    const escapedRaw = escapeLikePattern(rawQ);
    const rawPattern = `%${escapedRaw}%`;
    const rawPrefixPattern = `${escapedRaw}%`;
    const nfkcPattern = `%${escapeLikePattern(q)}%`;

    params.push(rawQ);
    const rawExactIdx = params.length;
    params.push(rawPattern);
    const rawPatternIdx = params.length;
    params.push(rawPrefixPattern);
    const rawPrefixIdx = params.length;

    const matchClauses = [
      `e.doc_text ILIKE $${rawPatternIdx}`,
      `e.expanded_doc ILIKE $${rawPatternIdx}`,
    ];
    if (nfkcPattern !== rawPattern) {
      params.push(nfkcPattern);
      const nfkcIdx = params.length;
      matchClauses.push(`e.doc_text ILIKE $${nfkcIdx}`, `e.expanded_doc ILIKE $${nfkcIdx}`);
    }
    const rankTerms = [
      `CASE WHEN lower(e.tag_key) = lower($${rawExactIdx}) THEN 100.0 ELSE 0.0 END`,
      `CASE WHEN lower(e.device_key) = lower($${rawExactIdx}) THEN 50.0 ELSE 0.0 END`,
      `CASE WHEN e.tag_key ILIKE $${rawPrefixIdx} THEN 40.0 ELSE 0.0 END`,
      `CASE WHEN e.tag_key ILIKE $${rawPatternIdx} OR e.display_name ILIKE $${rawPatternIdx} THEN 25.0 ELSE 0.0 END`,
      `CASE WHEN e.device_key ILIKE $${rawPatternIdx} OR e.device_name ILIKE $${rawPatternIdx} OR COALESCE(e.asset_path, '') ILIKE $${rawPatternIdx} OR COALESCE(e.asset_name, '') ILIKE $${rawPatternIdx} THEN 15.0 ELSE 0.0 END`,
      `CASE WHEN COALESCE(e.engineering_notes, '') ILIKE $${rawPatternIdx} OR COALESCE(e.operational_context, '') ILIKE $${rawPatternIdx} THEN 12.0 ELSE 0.0 END`,
    ];

    if (tsQuery) {
      params.push(tsQuery);
      const tsqIdx = params.length;
      // Reuse single precomputed `e.search_tsv` (never computes to_tsvector twice!)
      matchClauses.push(`e.search_tsv @@ to_tsquery('simple', $${tsqIdx})`);
      rankTerms.push(`ts_rank(e.search_tsv, to_tsquery('simple', $${tsqIdx})) * 20.0`);
    }

    if (unicodePatterns.length > 0) {
      params.push(unicodePatterns);
      const uIdx = params.length;
      matchClauses.push(`e.doc_text ILIKE ANY($${uIdx}::text[])`);
      rankTerms.push(
        `(SELECT COUNT(*)::double precision FROM unnest($${uIdx}::text[]) AS pat WHERE e.doc_text ILIKE pat) * 8.0`,
      );
    }

    params.push(parsedLimit);
    const limitIdx = params.length;

    const res = await client.query(
      `
      WITH scoped AS (
        SELECT
          t.project_id,
          t.tag_id,
          t.tag_key,
          t.display_name,
          t.data_type,
          t.unit,
          t.access_mode,
          t.enabled AS tag_enabled,
          d.id AS device_id,
          d.device_key,
          d.display_name AS device_name,
          d.device_type,
          d.brand,
          d.model,
          d.protocol_code,
          an.id AS asset_node_id,
          an.node_path AS asset_path,
          an.name AS asset_name,
          an.node_type AS asset_type,
          k.engineering_notes,
          k.operational_context,
          k.updated_at_ms AS knowledge_updated_at_ms,
          concat_ws(
            ' ',
            t.tag_key, t.display_name, t.unit, t.data_type,
            d.device_key, d.display_name, d.device_type, d.brand, d.model, d.protocol_code,
            an.node_path, an.name, an.node_type,
            k.engineering_notes, k.operational_context
          ) AS doc_text
        FROM core_tags t
        JOIN core_devices d
          ON d.id = t.device_id
         AND d.project_id = t.project_id
         AND d.deleted_at_ms IS NULL
        LEFT JOIN core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN ai_tag_knowledge k
          ON k.project_id = t.project_id
         AND k.tag_id = t.tag_id
        WHERE ${scopeWhere.join(' AND ')}
      ),
      expanded AS (
        SELECT
          s.*,
          (
            s.doc_text
            || ' ' || regexp_replace(s.doc_text, '[_./-]+', ' ', 'g')
            || ' ' || regexp_replace(s.doc_text, '([a-z0-9])([A-Z])', '\\1 \\2', 'g')
            || ' ' || regexp_replace(concat_ws(' ', s.tag_key, s.device_key), '[_./-]+', '', 'g')
          ) AS expanded_doc
        FROM scoped s
      ),
      enriched AS (
        SELECT
          x.*,
          to_tsvector('simple', x.expanded_doc) AS search_tsv
        FROM expanded x
      ),
      matched AS (
        SELECT
          e.project_id,
          e.tag_id,
          e.tag_key,
          e.display_name,
          e.data_type,
          e.unit,
          e.access_mode,
          e.tag_enabled,
          e.device_id,
          e.device_key,
          e.device_name,
          e.device_type,
          e.brand,
          e.model,
          e.protocol_code,
          e.asset_node_id,
          e.asset_path,
          e.asset_name,
          e.asset_type,
          e.engineering_notes,
          e.operational_context,
          e.knowledge_updated_at_ms,
          (${rankTerms.join(' + ')})::double precision AS rank
        FROM enriched e
        WHERE ${matchClauses.join(' OR ')}
      )
      SELECT
        m.*,
        COUNT(*) OVER()::int AS total_matched
      FROM matched m
      ORDER BY m.rank DESC, m.device_key ASC, m.tag_key ASC, m.tag_id ASC
      LIMIT $${limitIdx}
      `,
      params,
    );

    const totalMatched = res.rows.length > 0 ? Number(res.rows[0].total_matched) : 0;
    return {
      items: res.rows.map(mapCatalogTagRow),
      totalMatched,
      totalEntitled,
    };
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Conversations & Audited Messages
  // ---------------------------------------------------------------------------

  async function createConversation(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('createConversation requires an input object.', {
        code: 'INVALID_CONVERSATION',
        field: 'input',
      });
    }

    const id = input.id !== undefined && input.id !== null
      ? assertUuid(input.id, 'id')
      : generateUuidV7();
    const projectId = assertUuid(input.projectId ?? input.project_id, 'projectId');
    const ownerUserId = toOptionalUuid(input.ownerUserId ?? input.owner_user_id, 'ownerUserId');
    const title = toOptionalTrimmedString(input.title);
    const createdAtMs = assertFiniteMs(
      input.createdAtMs ?? input.created_at_ms ?? Date.now(),
      'createdAtMs',
    );

    if (!title || title.length > 180) {
      throw new ValidationError('title must be a non-empty string up to 180 characters.', {
        code: 'INVALID_CONVERSATION_TITLE',
        field: 'title',
      });
    }

    const res = await db.query(
      `
      INSERT INTO ai_conversations (
        id, project_id, owner_user_id, title, created_at_ms
      ) VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [id, projectId, ownerUserId, title, createdAtMs],
    );

    return mapConversationRow(res.rows[0]);
  }

  async function getConversation(projectId, conversationId, filter = {}) {
    const pid = toOptionalUuid(projectId, 'projectId');
    const cid = toOptionalUuid(conversationId, 'conversationId');
    if (!pid || !cid) return null;

    const params = [pid, cid];
    const where = ['project_id = $1', 'id = $2'];
    const ownerFilter = resolveOwnerFilter(filter);
    if (ownerFilter.active) {
      if (ownerFilter.value === null) {
        where.push('owner_user_id IS NULL');
      } else {
        params.push(ownerFilter.value);
        where.push(`owner_user_id = $${params.length}`);
      }
    }

    const res = await db.query(
      `SELECT * FROM ai_conversations WHERE ${where.join(' AND ')}`,
      params,
    );
    return mapConversationRow(res.rows[0]);
  }

  async function listConversations(projectId, filter = {}) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    const ownerFilter = resolveOwnerFilter(filter);
    if (ownerFilter.active) {
      if (ownerFilter.value === null) {
        where.push('owner_user_id IS NULL');
      } else {
        params.push(ownerFilter.value);
        where.push(`owner_user_id = $${params.length}`);
      }
    }

    const rawLimit =
      filter && filter.limit !== undefined && filter.limit !== null
        ? filter.limit
        : DEFAULT_CONVERSATION_LIMIT;
    const limit = assertBoundedLimit(rawLimit, 'limit', MAX_CONVERSATION_LIMIT);
    params.push(limit);

    const res = await db.query(
      `
      SELECT *
      FROM ai_conversations
      WHERE ${where.join(' AND ')}
      ORDER BY created_at_ms DESC, id DESC
      LIMIT $${params.length}
      `,
      params,
    );

    return res.rows.map(mapConversationRow);
  }

  async function deleteConversations(projectId, filter = {}) {
    const pid = toOptionalUuid(projectId, 'projectId');
    if (!pid) {
      return { deleted: false, deletedCount: 0 };
    }

    const params = [pid];
    const where = ['project_id = $1'];
    const ownerFilter = resolveOwnerFilter(filter);
    if (ownerFilter.active) {
      if (ownerFilter.value === null) {
        where.push('owner_user_id IS NULL');
      } else {
        params.push(ownerFilter.value);
        where.push(`owner_user_id = $${params.length}`);
      }
    }

    const res = await db.query(
      `DELETE FROM ai_conversations WHERE ${where.join(' AND ')}`,
      params,
    );
    const deletedCount = Number(res.rowCount || 0);
    return { deleted: deletedCount > 0, deletedCount };
  }

  async function appendMessage(input) {
    if (!input || typeof input !== 'object') {
      throw new ValidationError('appendMessage requires an input object.', {
        code: 'INVALID_MESSAGE',
        field: 'input',
      });
    }

    const conversationId = assertUuid(
      input.conversationId ?? input.conversation_id,
      'conversationId',
    );
    const projectId = toOptionalUuid(input.projectId ?? input.project_id, 'projectId');
    const ownerUserId = toOptionalUuid(input.ownerUserId ?? input.owner_user_id, 'ownerUserId');
    const executedByUserId = toOptionalUuid(
      input.executedByUserId ?? input.executed_by_user_id,
      'executedByUserId',
    );
    const role = toOptionalTrimmedString(input.role);
    const content = input.content;
    const evidenceJson = normalizeJsonValue(
      input.evidenceJson !== undefined ? input.evidenceJson : input.evidence_json,
      [],
      'evidenceJson',
    );
    const allowedScopeJson = normalizeJsonValue(
      input.allowedScopeJson !== undefined ? input.allowedScopeJson : input.allowed_scope_json,
      {},
      'allowedScopeJson',
    );
    const modelUsed = toOptionalTrimmedString(input.modelUsed ?? input.model_used);
    const promptTokens = toNullableNonNegativeInt(
      input.promptTokens !== undefined ? input.promptTokens : input.prompt_tokens,
      'promptTokens',
    );
    const completionTokens = toNullableNonNegativeInt(
      input.completionTokens !== undefined
        ? input.completionTokens
        : input.completion_tokens,
      'completionTokens',
    );
    const latencyMs = toNullableNonNegativeInt(
      input.latencyMs !== undefined ? input.latencyMs : input.latency_ms,
      'latencyMs',
    );
    const createdAtMs = assertFiniteMs(
      input.createdAtMs ?? input.created_at_ms ?? Date.now(),
      'createdAtMs',
    );

    if (!role || !VALID_MESSAGE_ROLES.has(role)) {
      throw new ValidationError(
        `role must be one of: ${Array.from(VALID_MESSAGE_ROLES).join(', ')}`,
        { code: 'INVALID_MESSAGE_ROLE', field: 'role' },
      );
    }
    if (typeof content !== 'string') {
      throw new ValidationError('content must be a string.', {
        code: 'INVALID_MESSAGE_CONTENT',
        field: 'content',
      });
    }
    if (modelUsed && modelUsed.length > 80) {
      throw new ValidationError('modelUsed must not exceed 80 characters.', {
        code: 'INVALID_MODEL_USED',
        field: 'modelUsed',
      });
    }

    const ownerFilter = resolveOwnerFilter(input);
    if (projectId || ownerFilter.active) {
      const params = [
        conversationId,
        executedByUserId,
        role,
        content,
        JSON.stringify(evidenceJson),
        JSON.stringify(allowedScopeJson),
        modelUsed,
        promptTokens,
        completionTokens,
        latencyMs,
        createdAtMs,
      ];
      const scopeWhere = ['c.id = $1'];
      if (projectId) {
        params.push(projectId);
        scopeWhere.push(`c.project_id = $${params.length}`);
      }
      if (ownerFilter.active) {
        if (ownerFilter.value === null) {
          scopeWhere.push('c.owner_user_id IS NULL');
        } else {
          params.push(ownerFilter.value);
          scopeWhere.push(`c.owner_user_id = $${params.length}`);
        }
      }

      const res = await db.query(
        `
        INSERT INTO ai_messages (
          conversation_id, executed_by_user_id, role, content,
          evidence_json, allowed_scope_json, model_used,
          prompt_tokens, completion_tokens, latency_ms, created_at_ms
        )
        SELECT
          c.id, $2, $3, $4,
          $5::jsonb, $6::jsonb, $7,
          $8, $9, $10, $11
        FROM ai_conversations c
        WHERE ${scopeWhere.join(' AND ')}
        RETURNING *
        `,
        params,
      );

      if (res.rows.length === 0) {
        throw new ValidationError('Conversation not found in project/user scope.', {
          code: 'CONVERSATION_NOT_FOUND',
          field: 'conversationId',
        });
      }
      return mapMessageRow(res.rows[0]);
    }

    const res = await db.query(
      `
      INSERT INTO ai_messages (
        conversation_id, executed_by_user_id, role, content,
        evidence_json, allowed_scope_json, model_used,
        prompt_tokens, completion_tokens, latency_ms, created_at_ms
      ) VALUES (
        $1, $2, $3, $4,
        $5::jsonb, $6::jsonb, $7,
        $8, $9, $10, $11
      )
      RETURNING *
      `,
      [
        conversationId,
        executedByUserId,
        role,
        content,
        JSON.stringify(evidenceJson),
        JSON.stringify(allowedScopeJson),
        modelUsed,
        promptTokens,
        completionTokens,
        latencyMs,
        createdAtMs,
      ],
    );

    return mapMessageRow(res.rows[0]);
  }

  async function listMessages(conversationId, filter = {}) {
    const cid = toOptionalUuid(conversationId, 'conversationId');
    if (!cid) return [];

    const params = [cid];
    const where = ['m.conversation_id = $1'];
    let joinSql = '';

    if (filter && typeof filter === 'object') {
      const projectId = toOptionalUuid(filter.projectId ?? filter.project_id, 'projectId');
      const ownerFilter = resolveOwnerFilter(filter);
      if (projectId || ownerFilter.active) {
        joinSql = 'JOIN ai_conversations c ON c.id = m.conversation_id';
        if (projectId) {
          params.push(projectId);
          where.push(`c.project_id = $${params.length}`);
        }
        if (ownerFilter.active) {
          if (ownerFilter.value === null) {
            where.push('c.owner_user_id IS NULL');
          } else {
            params.push(ownerFilter.value);
            where.push(`c.owner_user_id = $${params.length}`);
          }
        }
      }

      const rawAfterId = filter.afterId !== undefined ? filter.afterId : filter.after_id;
      if (rawAfterId !== undefined && rawAfterId !== null) {
        const afterId = assertNonNegativeInt(rawAfterId, 'afterId');
        params.push(afterId);
        where.push(`m.id > $${params.length}`);
      }
    }

    const rawLimit =
      filter && filter.limit !== undefined && filter.limit !== null
        ? filter.limit
        : DEFAULT_MESSAGE_LIMIT;
    const limit = assertBoundedLimit(rawLimit, 'limit', MAX_MESSAGE_LIMIT);
    params.push(limit);

    const res = await db.query(
      `
      SELECT m.*
      FROM ai_messages m
      ${joinSql}
      WHERE ${where.join(' AND ')}
      ORDER BY m.id ASC
      LIMIT $${params.length}
      `,
      params,
    );

    return res.rows.map(mapMessageRow);
  }

  // ---------------------------------------------------------------------------
  // 4. Read-Only Enterprise Evidence Queries (BEGIN TRANSACTION READ ONLY)
  // ---------------------------------------------------------------------------

  async function queryLatestValues(
    projectId,
    {
      tagIds,
      allowedTagIds,
      deviceIds = null,
      assetNodeIds = null,
      scopeAll = false,
      staleThresholdMs = 30000,
      nowMs = Date.now(),
    } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    const scope = resolveEvidenceScopeInput({
      tagIds,
      allowedTagIds,
      deviceIds,
      assetNodeIds,
      scopeAll,
    });
    const threshold = assertNonNegativeInt(staleThresholdMs, 'staleThresholdMs');
    const referenceNowMs = assertFiniteMs(nowMs, 'nowMs');

    return runReadOnlyTx(async (client) => {
      const requestedTagCount = await countScopedTagsSql(client, pid, scope);
      const mod = await checkModuleAvailability(client, pid, 'mod_historian', ['hist_samples']);
      if (!mod.available) {
        return {
          moduleInstalled: false,
          moduleKey: 'mod_historian',
          reason: mod.reason,
          checkedAtMs: referenceNowMs,
          staleThresholdMs: threshold,
          requestedTagCount,
          returnedCount: 0,
          missingTagCount: requestedTagCount,
          items: [],
        };
      }

      if (scope.empty || requestedTagCount === 0) {
        return {
          moduleInstalled: true,
          checkedAtMs: referenceNowMs,
          staleThresholdMs: threshold,
          requestedTagCount: 0,
          returnedCount: 0,
          missingTagCount: 0,
          items: [],
        };
      }

      // Phase A: Bounded hot-window LATERAL backward B-tree seek (no full-table DISTINCT ON scan!)
      const recentFromMs =
        referenceNowMs - Math.max(threshold * 24, LATEST_HOT_LOOKBACK_MIN_MS);

      const phaseAParams = [pid, recentFromMs];
      const phaseAWhere = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];
      appendSqlTagScope(phaseAParams, phaseAWhere, scope);

      const phaseARes = await client.query(
        `
        SELECT
          t.tag_id,
          t.tag_key,
          t.display_name AS tag_display_name,
          t.unit,
          t.data_type,
          d.id AS device_id,
          d.device_key,
          d.display_name AS device_name,
          an.node_path AS asset_path,
          an.name AS asset_name,
          s.value_num,
          s.value_text,
          s.status_code,
          s.source_ts_ms,
          s.ingested_ts_ms
        FROM public.core_tags t
        JOIN public.core_devices d
          ON d.id = t.device_id
         AND d.project_id = $1
         AND d.deleted_at_ms IS NULL
        LEFT JOIN public.core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN LATERAL (
          SELECT
            hs.value_num,
            hs.value_text,
            hs.status_code,
            hs.source_ts_ms,
            hs.ingested_ts_ms
          FROM public.hist_samples hs
          WHERE hs.tag_id = t.tag_id
            AND hs.source_ts_ms >= $2::bigint
          ORDER BY hs.source_ts_ms DESC
          LIMIT 1
        ) s ON true
        WHERE ${phaseAWhere.join(' AND ')}
        ORDER BY d.device_key ASC, t.tag_key ASC, t.tag_id ASC
        `,
        phaseAParams,
      );

      const missingFromRecentIds = [];
      for (const row of phaseARes.rows) {
        if (row.source_ts_ms === null || row.source_ts_ms === undefined) {
          missingFromRecentIds.push(Number(row.tag_id));
        }
      }

      // Phase B: Unbounded LATERAL seek ONLY for tags with no recent sample
      const phaseBByTagId = new Map();
      if (missingFromRecentIds.length > 0) {
        const phaseBRes = await client.query(
          `
          SELECT
            t.tag_id,
            s.value_num,
            s.value_text,
            s.status_code,
            s.source_ts_ms,
            s.ingested_ts_ms
          FROM public.core_tags t
          JOIN LATERAL (
            SELECT
              hs.value_num,
              hs.value_text,
              hs.status_code,
              hs.source_ts_ms,
              hs.ingested_ts_ms
            FROM public.hist_samples hs
            WHERE hs.tag_id = t.tag_id
            ORDER BY hs.source_ts_ms DESC
            LIMIT 1
          ) s ON true
          WHERE t.project_id = $1
            AND t.deleted_at_ms IS NULL
            AND t.tag_id = ANY($2::bigint[])
          `,
          [pid, missingFromRecentIds],
        );
        for (const r of phaseBRes.rows) {
          phaseBByTagId.set(Number(r.tag_id), r);
        }
      }

      const items = [];
      for (const row of phaseARes.rows) {
        const tagId = Number(row.tag_id);
        const sample =
          row.source_ts_ms !== null && row.source_ts_ms !== undefined
            ? row
            : phaseBByTagId.get(tagId) || null;
        if (!sample) continue;

        const statusCode = Number(sample.status_code ?? 0);
        const sourceTsMs = Number(sample.source_ts_ms);
        const ingestedTsMs = Number(sample.ingested_ts_ms);
        items.push({
          tagId,
          tagKey: String(row.tag_key),
          displayName: String(row.tag_display_name),
          valueNum: toNullableNumber(sample.value_num),
          valueText: toNullableString(sample.value_text),
          unit: toNullableString(row.unit),
          dataType: String(row.data_type),
          statusCode,
          quality: classifyOpcUaQuality(statusCode),
          sourceTsMs,
          ingestedTsMs,
          isStale: referenceNowMs - sourceTsMs > threshold,
          deviceId: String(row.device_id),
          deviceKey: String(row.device_key),
          deviceName: String(row.device_name),
          assetPath: toNullableString(row.asset_path),
          assetName: toNullableString(row.asset_name),
        });
      }

      return {
        moduleInstalled: true,
        checkedAtMs: referenceNowMs,
        staleThresholdMs: threshold,
        requestedTagCount,
        returnedCount: items.length,
        missingTagCount: Math.max(requestedTagCount - items.length, 0),
        items,
      };
    });
  }

  async function queryHistorySummary(
    projectId,
    {
      tagIds,
      allowedTagIds,
      deviceIds = null,
      assetNodeIds = null,
      scopeAll = false,
      fromMs,
      toMs,
      groupBy = 'tag',
      orderBy = null,
      limit = 100,
    } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    const scope = resolveEvidenceScopeInput({
      tagIds,
      allowedTagIds,
      deviceIds,
      assetNodeIds,
      scopeAll,
    });
    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');
    if (startMs > endMs) {
      throw new ValidationError(`fromMs (${startMs}) must be <= toMs (${endMs}).`, {
        code: 'INVALID_TIME_RANGE',
        field: 'fromMs',
      });
    }

    const resolvedGroupBy = String(groupBy || 'tag').trim().toLowerCase();
    if (!HISTORY_GROUP_BY_SET.has(resolvedGroupBy)) {
      throw new ValidationError(
        `groupBy must be one of: ${Array.from(HISTORY_GROUP_BY_SET).join(', ')}.`,
        { code: 'INVALID_GROUP_BY', field: 'groupBy' },
      );
    }

    let orderBySql = 'group_key ASC';
    if (orderBy !== null && orderBy !== undefined && String(orderBy).trim() !== '') {
      const key = String(orderBy).trim().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(HISTORY_ORDER_BY_CLAUSES, key)) {
        throw new ValidationError(
          `orderBy must be one of: ${Object.keys(HISTORY_ORDER_BY_CLAUSES).join(', ')}.`,
          { code: 'INVALID_ORDER_BY', field: 'orderBy' },
        );
      }
      orderBySql = HISTORY_ORDER_BY_CLAUSES[key];
    }

    const parsedLimit = assertBoundedLimit(limit, 'limit', MAX_QUERY_LIMIT);

    return runReadOnlyTx(async (client) => {
      const requestedTagCount = await countScopedTagsSql(client, pid, scope);
      const mod = await checkModuleAvailability(client, pid, 'mod_historian', ['hist_samples']);
      if (!mod.available) {
        return {
          moduleInstalled: false,
          moduleKey: 'mod_historian',
          reason: mod.reason,
          projectId: pid,
          fromMs: startMs,
          toMs: endMs,
          groupBy: resolvedGroupBy,
          resolution: null,
          sourceTable: null,
          coverage: {
            rollupTagCount: 0,
            rawFallbackTagCount: 0,
            tailRawIncluded: false,
          },
          requestedTagCount,
          totalGroups: 0,
          items: [],
          qualityGaps: [],
        };
      }

      if (scope.empty || requestedTagCount === 0) {
        return {
          moduleInstalled: true,
          projectId: pid,
          fromMs: startMs,
          toMs: endMs,
          groupBy: resolvedGroupBy,
          resolution: 'raw',
          sourceTable: 'hist_samples',
          coverage: {
            rollupTagCount: 0,
            rawFallbackTagCount: 0,
            tailRawIncluded: false,
          },
          requestedTagCount: 0,
          totalGroups: 0,
          items: [],
          qualityGaps: [],
        };
      }

      const auxTables = await checkTablesExist(client, [
        'hist_rollups_1m',
        'hist_rollups_1h',
        'hist_rollups_1d',
        'hist_quality_gaps',
      ]);

      // Auto-resolution rollup selection with strict interior bucket bounds + hybrid raw stitching
      const spanMs = endMs - startMs;
      const candidates = resolveRollupCandidates(spanMs);
      let chosenResolution = 'raw';
      let chosenSourceTable = 'hist_samples';
      let chosenSpec = null;
      let interiorFromMs = startMs;
      let interiorEndExclusiveMs = endMs + 1;

      for (const candidate of candidates) {
        const spec = ROLLUP_SOURCE_TABLES[candidate];
        if (!auxTables[spec.table]) continue;

        const candInteriorFrom = Math.ceil(startMs / spec.bucketMs) * spec.bucketMs;
        const candInteriorEndExcl = Math.floor((endMs + 1) / spec.bucketMs) * spec.bucketMs;
        if (candInteriorFrom >= candInteriorEndExcl) continue;

        const probeParams = [pid, candInteriorFrom, candInteriorEndExcl];
        const probeWhere = [
          't.project_id = $1',
          't.deleted_at_ms IS NULL',
          'r.bucket_ms >= $2::bigint',
          'r.bucket_ms < $3::bigint',
        ];
        appendSqlTagScope(probeParams, probeWhere, scope);

        const probeRes = await client.query(
          `
          SELECT COUNT(DISTINCT r.tag_id)::int AS rollup_tag_count
          FROM public.${spec.table} r
          JOIN public.core_tags t
            ON t.tag_id = r.tag_id
           AND t.project_id = $1
           AND t.deleted_at_ms IS NULL
          JOIN public.core_devices d
            ON d.id = t.device_id
           AND d.project_id = $1
           AND d.deleted_at_ms IS NULL
          LEFT JOIN public.core_asset_nodes an
            ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
           AND an.project_id = $1
           AND an.deleted_at_ms IS NULL
          WHERE ${probeWhere.join(' AND ')}
          `,
          probeParams,
        );

        if (Number(probeRes.rows[0]?.rollup_tag_count ?? 0) > 0) {
          chosenResolution = candidate;
          chosenSourceTable = spec.table;
          chosenSpec = spec;
          interiorFromMs = candInteriorFrom;
          interiorEndExclusiveMs = candInteriorEndExcl;
          break;
        }
      }

      // Build grouped CTE (strict mixed-unit protection + validTagCount + O(1) last_val)
      const mixedUnitsExpr = `(
        COUNT(DISTINCT NULLIF(btrim(pt.unit), '')) > 1
        OR (
          COUNT(DISTINCT NULLIF(btrim(pt.unit), '')) = 1
          AND COUNT(*) FILTER (WHERE pt.unit IS NULL OR btrim(pt.unit) = '') > 0
        )
      )`;

      const uniformUnitExpr = `CASE WHEN NOT ${mixedUnitsExpr} THEN MIN(NULLIF(btrim(pt.unit), '')) ELSE NULL END`;
      const unitsPresentExpr = `COALESCE(ARRAY_AGG(DISTINCT NULLIF(btrim(pt.unit), '') ORDER BY NULLIF(btrim(pt.unit), '')) FILTER (WHERE NULLIF(btrim(pt.unit), '') IS NOT NULL), ARRAY[]::text[])`;

      let groupedCteSql;
      if (resolvedGroupBy === 'tag') {
        groupedCteSql = `
          SELECT
            pt.tag_key AS group_key,
            pt.tag_name AS group_label,
            pt.tag_id,
            pt.tag_key,
            NULLIF(btrim(pt.unit), '') AS unit,
            false AS has_mixed_units,
            CASE WHEN NULLIF(btrim(pt.unit), '') IS NOT NULL THEN ARRAY[btrim(pt.unit)]::text[] ELSE ARRAY[]::text[] END AS units_present,
            pt.device_id,
            pt.device_key,
            pt.device_name,
            pt.asset_node_id,
            pt.asset_path,
            pt.asset_name,
            1::int AS tag_count,
            CASE WHEN pt.valid_num_count > 0 THEN 1 ELSE 0 END::int AS valid_tag_count,
            pt.total_samples,
            pt.good_samples,
            pt.uncertain_samples,
            pt.bad_samples,
            pt.min_val,
            pt.max_val,
            pt.avg_val,
            pt.sum_val,
            pt.avg_val AS sum_of_tag_avg,
            pt.last_val AS sum_of_tag_last,
            pt.last_val,
            pt.first_ts_ms,
            pt.last_ts_ms
          FROM per_tag pt
        `;
      } else if (resolvedGroupBy === 'device') {
        groupedCteSql = `
          SELECT
            pt.device_key AS group_key,
            pt.device_name AS group_label,
            NULL::bigint AS tag_id,
            NULL::varchar AS tag_key,
            ${uniformUnitExpr} AS unit,
            ${mixedUnitsExpr} AS has_mixed_units,
            ${unitsPresentExpr} AS units_present,
            pt.device_id,
            pt.device_key,
            pt.device_name,
            MIN(pt.asset_node_id::text)::uuid AS asset_node_id,
            MIN(pt.asset_path) AS asset_path,
            MIN(pt.asset_name) AS asset_name,
            COUNT(*)::int AS tag_count,
            COUNT(*) FILTER (WHERE pt.valid_num_count > 0)::int AS valid_tag_count,
            SUM(pt.total_samples)::bigint AS total_samples,
            SUM(pt.good_samples)::bigint AS good_samples,
            SUM(pt.uncertain_samples)::bigint AS uncertain_samples,
            SUM(pt.bad_samples)::bigint AS bad_samples,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MIN(pt.min_val) END AS min_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MAX(pt.max_val) END AS max_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) / NULLIF(SUM(pt.valid_num_count)::double precision, 0) END AS avg_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) END AS sum_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.avg_val) END AS sum_of_tag_avg,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.last_val) END AS sum_of_tag_last,
            NULL::double precision AS last_val,
            MIN(pt.first_ts_ms) AS first_ts_ms,
            MAX(pt.last_ts_ms) AS last_ts_ms
          FROM per_tag pt
          GROUP BY pt.device_id, pt.device_key, pt.device_name
        `;
      } else if (resolvedGroupBy === 'asset') {
        groupedCteSql = `
          SELECT
            pt.asset_path AS group_key,
            pt.asset_name AS group_label,
            NULL::bigint AS tag_id,
            NULL::varchar AS tag_key,
            ${uniformUnitExpr} AS unit,
            ${mixedUnitsExpr} AS has_mixed_units,
            ${unitsPresentExpr} AS units_present,
            NULL::uuid AS device_id,
            NULL::varchar AS device_key,
            NULL::varchar AS device_name,
            pt.asset_node_id,
            pt.asset_path,
            pt.asset_name,
            COUNT(*)::int AS tag_count,
            COUNT(*) FILTER (WHERE pt.valid_num_count > 0)::int AS valid_tag_count,
            SUM(pt.total_samples)::bigint AS total_samples,
            SUM(pt.good_samples)::bigint AS good_samples,
            SUM(pt.uncertain_samples)::bigint AS uncertain_samples,
            SUM(pt.bad_samples)::bigint AS bad_samples,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MIN(pt.min_val) END AS min_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MAX(pt.max_val) END AS max_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) / NULLIF(SUM(pt.valid_num_count)::double precision, 0) END AS avg_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) END AS sum_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.avg_val) END AS sum_of_tag_avg,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.last_val) END AS sum_of_tag_last,
            NULL::double precision AS last_val,
            MIN(pt.first_ts_ms) AS first_ts_ms,
            MAX(pt.last_ts_ms) AS last_ts_ms
          FROM per_tag pt
          GROUP BY pt.asset_node_id, pt.asset_path, pt.asset_name
        `;
      } else {
        groupedCteSql = `
          SELECT
            'project'::text AS group_key,
            'Project Total'::text AS group_label,
            NULL::bigint AS tag_id,
            NULL::varchar AS tag_key,
            ${uniformUnitExpr} AS unit,
            ${mixedUnitsExpr} AS has_mixed_units,
            ${unitsPresentExpr} AS units_present,
            NULL::uuid AS device_id,
            NULL::varchar AS device_key,
            NULL::varchar AS device_name,
            NULL::uuid AS asset_node_id,
            NULL::varchar AS asset_path,
            NULL::varchar AS asset_name,
            COUNT(*)::int AS tag_count,
            COUNT(*) FILTER (WHERE pt.valid_num_count > 0)::int AS valid_tag_count,
            SUM(pt.total_samples)::bigint AS total_samples,
            SUM(pt.good_samples)::bigint AS good_samples,
            SUM(pt.uncertain_samples)::bigint AS uncertain_samples,
            SUM(pt.bad_samples)::bigint AS bad_samples,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MIN(pt.min_val) END AS min_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE MAX(pt.max_val) END AS max_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) / NULLIF(SUM(pt.valid_num_count)::double precision, 0) END AS avg_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.sum_val) END AS sum_val,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.avg_val) END AS sum_of_tag_avg,
            CASE WHEN ${mixedUnitsExpr} THEN NULL ELSE SUM(pt.last_val) END AS sum_of_tag_last,
            NULL::double precision AS last_val,
            MIN(pt.first_ts_ms) AS first_ts_ms,
            MAX(pt.last_ts_ms) AS last_ts_ms
          FROM per_tag pt
          HAVING COUNT(*) > 0
        `;
      }

      let summaryRes;
      if (!chosenSpec) {
        // Pure raw path: aligned strictly with OPC-UA GOOD (status_code = 0) + O(1) LATERAL last_val
        const rawParams = [pid, startMs, endMs, parsedLimit];
        const rawTagWhere = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];
        appendSqlTagScope(rawParams, rawTagWhere, scope);

        summaryRes = await client.query(
          `
          WITH target_tags AS (
            SELECT
              t.tag_id,
              t.tag_key,
              t.display_name AS tag_name,
              t.unit,
              d.id AS device_id,
              d.device_key,
              d.display_name AS device_name,
              an.id AS asset_node_id,
              COALESCE(an.node_path, 'unassigned') AS asset_path,
              COALESCE(an.name, 'Unassigned') AS asset_name
            FROM public.core_tags t
            JOIN public.core_devices d
              ON d.id = t.device_id
             AND d.project_id = $1
             AND d.deleted_at_ms IS NULL
            LEFT JOIN public.core_asset_nodes an
              ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
             AND an.project_id = $1
             AND an.deleted_at_ms IS NULL
            WHERE ${rawTagWhere.join(' AND ')}
          ),
          raw_agg AS (
            SELECT
              hs.tag_id,
              COUNT(*)::bigint AS total_samples,
              COUNT(*) FILTER (WHERE hs.status_code = 0)::bigint AS good_samples,
              COUNT(*) FILTER (WHERE hs.status_code > 0)::bigint AS uncertain_samples,
              COUNT(*) FILTER (WHERE hs.status_code < 0)::bigint AS bad_samples,
              COUNT(hs.value_num) FILTER (WHERE hs.status_code = 0)::bigint AS valid_num_count,
              MIN(hs.value_num) FILTER (WHERE hs.status_code = 0) AS min_val,
              MAX(hs.value_num) FILTER (WHERE hs.status_code = 0) AS max_val,
              AVG(hs.value_num) FILTER (WHERE hs.status_code = 0) AS avg_val,
              SUM(hs.value_num) FILTER (WHERE hs.status_code = 0) AS sum_val,
              MIN(hs.source_ts_ms) AS first_ts_ms,
              MAX(hs.source_ts_ms) AS last_ts_ms
            FROM public.hist_samples hs
            JOIN target_tags tt ON tt.tag_id = hs.tag_id
            WHERE hs.source_ts_ms >= $2::bigint
              AND hs.source_ts_ms <= $3::bigint
            GROUP BY hs.tag_id
          ),
          per_tag AS (
            SELECT
              tt.tag_id,
              tt.tag_key,
              tt.tag_name,
              tt.unit,
              tt.device_id,
              tt.device_key,
              tt.device_name,
              tt.asset_node_id,
              tt.asset_path,
              tt.asset_name,
              ra.total_samples,
              ra.good_samples,
              ra.uncertain_samples,
              ra.bad_samples,
              ra.valid_num_count,
              ra.min_val,
              ra.max_val,
              ra.avg_val,
              ra.sum_val,
              lv.last_val,
              ra.first_ts_ms,
              ra.last_ts_ms
            FROM raw_agg ra
            JOIN target_tags tt ON tt.tag_id = ra.tag_id
            LEFT JOIN LATERAL (
              SELECT hs2.value_num AS last_val
              FROM public.hist_samples hs2
              WHERE hs2.tag_id = ra.tag_id
                AND hs2.source_ts_ms >= $2::bigint
                AND hs2.source_ts_ms <= $3::bigint
                AND hs2.status_code = 0
                AND hs2.value_num IS NOT NULL
              ORDER BY hs2.source_ts_ms DESC
              LIMIT 1
            ) lv ON true
          ),
          tag_stats AS (
            SELECT
              COUNT(*)::int AS total_evaluated_tags,
              COUNT(*) FILTER (WHERE bad_samples > 0)::int AS total_bad_tags,
              COUNT(*) FILTER (WHERE uncertain_samples > 0)::int AS total_uncertain_tags
            FROM per_tag
          ),
          grouped AS (
            ${groupedCteSql}
          )
          SELECT
            g.*,
            COUNT(*) OVER()::int AS total_groups,
            ts.total_evaluated_tags,
            ts.total_bad_tags,
            ts.total_uncertain_tags,
            0::int AS cov_rollup_tags,
            0::int AS cov_raw_fallback_tags,
            false AS cov_tail_raw_included
          FROM grouped g
          CROSS JOIN tag_stats ts
          ORDER BY ${orderBySql}
          LIMIT $4
          `,
          rawParams,
        );
      } else {
        // Hybrid stitched rollup + raw path: ZERO dropped tags, ZERO lost tail, ZERO out-of-window bleed
        const hybParams = [
          pid,
          startMs,
          endMs,
          interiorFromMs,
          interiorEndExclusiveMs,
          chosenSpec.bucketMs,
          parsedLimit,
        ];
        const hybTagWhere = ['t.project_id = $1', 't.deleted_at_ms IS NULL'];
        appendSqlTagScope(hybParams, hybTagWhere, scope);

        summaryRes = await client.query(
          `
          WITH target_tags AS (
            SELECT
              t.tag_id,
              t.tag_key,
              t.display_name AS tag_name,
              t.unit,
              d.id AS device_id,
              d.device_key,
              d.display_name AS device_name,
              an.id AS asset_node_id,
              COALESCE(an.node_path, 'unassigned') AS asset_path,
              COALESCE(an.name, 'Unassigned') AS asset_name
            FROM public.core_tags t
            JOIN public.core_devices d
              ON d.id = t.device_id
             AND d.project_id = $1
             AND d.deleted_at_ms IS NULL
            LEFT JOIN public.core_asset_nodes an
              ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
             AND an.project_id = $1
             AND an.deleted_at_ms IS NULL
            WHERE ${hybTagWhere.join(' AND ')}
          ),
          rollup_per_tag AS (
            SELECT
              r.tag_id,
              SUM(r.sample_count)::bigint AS total_samples,
              SUM(GREATEST(r.sample_count - r.bad_count, 0))::bigint AS good_samples,
              0::bigint AS uncertain_samples,
              SUM(r.bad_count)::bigint AS bad_samples,
              SUM(CASE WHEN r.avg_val IS NOT NULL THEN GREATEST(r.sample_count - r.bad_count, 0) ELSE 0 END)::bigint AS valid_num_count,
              MIN(r.min_val) AS min_val,
              MAX(r.max_val) AS max_val,
              SUM(r.avg_val * GREATEST(r.sample_count - r.bad_count, 0)) FILTER (WHERE r.avg_val IS NOT NULL) AS sum_val,
              MIN(r.bucket_ms) AS first_ts_ms,
              MAX(r.bucket_ms) AS max_bucket_ms
            FROM public.${chosenSpec.table} r
            JOIN target_tags tt ON tt.tag_id = r.tag_id
            WHERE r.bucket_ms >= $4::bigint
              AND r.bucket_ms < $5::bigint
            GROUP BY r.tag_id
          ),
          raw_ranges AS (
            -- Tags lacking any rollup rows -> full raw fallback [startMs, endMs]
            SELECT tt.tag_id, $2::bigint AS raw_from_ms, $3::bigint AS raw_to_ms, true AS is_fallback, false AS is_tail
            FROM target_tags tt
            LEFT JOIN rollup_per_tag rp ON rp.tag_id = tt.tag_id
            WHERE rp.tag_id IS NULL
            UNION ALL
            -- Leading partial/un-rolled-up edge [startMs, first_bucket - 1]
            SELECT rp.tag_id, $2::bigint AS raw_from_ms, (rp.first_ts_ms - 1) AS raw_to_ms, false AS is_fallback, false AS is_tail
            FROM rollup_per_tag rp
            WHERE $2::bigint < rp.first_ts_ms
            UNION ALL
            -- Trailing un-rolled-up tail [max_bucket + bucketMs, endMs]
            SELECT rp.tag_id, (rp.max_bucket_ms + $6::bigint) AS raw_from_ms, $3::bigint AS raw_to_ms, false AS is_fallback, true AS is_tail
            FROM rollup_per_tag rp
            WHERE (rp.max_bucket_ms + $6::bigint) <= $3::bigint
          ),
          raw_per_tag AS (
            SELECT
              rr.tag_id,
              BOOL_OR(rr.is_fallback) AS used_raw_fallback,
              BOOL_OR(rr.is_tail) AS used_raw_tail,
              COUNT(*)::bigint AS total_samples,
              COUNT(*) FILTER (WHERE hs.status_code = 0)::bigint AS good_samples,
              COUNT(*) FILTER (WHERE hs.status_code > 0)::bigint AS uncertain_samples,
              COUNT(*) FILTER (WHERE hs.status_code < 0)::bigint AS bad_samples,
              COUNT(hs.value_num) FILTER (WHERE hs.status_code = 0)::bigint AS valid_num_count,
              MIN(hs.value_num) FILTER (WHERE hs.status_code = 0) AS min_val,
              MAX(hs.value_num) FILTER (WHERE hs.status_code = 0) AS max_val,
              SUM(hs.value_num) FILTER (WHERE hs.status_code = 0) AS sum_val,
              MIN(hs.source_ts_ms) AS first_ts_ms,
              MAX(hs.source_ts_ms) AS last_ts_ms
            FROM raw_ranges rr
            JOIN public.hist_samples hs
              ON hs.tag_id = rr.tag_id
             AND hs.source_ts_ms >= rr.raw_from_ms
             AND hs.source_ts_ms <= rr.raw_to_ms
            GROUP BY rr.tag_id
          ),
          per_tag AS (
            SELECT
              tt.tag_id,
              tt.tag_key,
              tt.tag_name,
              tt.unit,
              tt.device_id,
              tt.device_key,
              tt.device_name,
              tt.asset_node_id,
              tt.asset_path,
              tt.asset_name,
              (rp.tag_id IS NOT NULL) AS used_rollup,
              COALESCE(rawp.used_raw_fallback, false) AS used_raw_fallback,
              COALESCE(rawp.used_raw_tail, false) AS used_raw_tail,
              (COALESCE(rp.total_samples, 0) + COALESCE(rawp.total_samples, 0))::bigint AS total_samples,
              (COALESCE(rp.good_samples, 0) + COALESCE(rawp.good_samples, 0))::bigint AS good_samples,
              (COALESCE(rp.uncertain_samples, 0) + COALESCE(rawp.uncertain_samples, 0))::bigint AS uncertain_samples,
              (COALESCE(rp.bad_samples, 0) + COALESCE(rawp.bad_samples, 0))::bigint AS bad_samples,
              (COALESCE(rp.valid_num_count, 0) + COALESCE(rawp.valid_num_count, 0))::bigint AS valid_num_count,
              LEAST(rp.min_val, rawp.min_val) AS min_val,
              GREATEST(rp.max_val, rawp.max_val) AS max_val,
              CASE
                WHEN rp.sum_val IS NULL AND rawp.sum_val IS NULL THEN NULL
                ELSE COALESCE(rp.sum_val, 0.0) + COALESCE(rawp.sum_val, 0.0)
              END AS sum_val,
              CASE
                WHEN (COALESCE(rp.valid_num_count, 0) + COALESCE(rawp.valid_num_count, 0)) = 0 THEN NULL
                ELSE (COALESCE(rp.sum_val, 0.0) + COALESCE(rawp.sum_val, 0.0))
                     / (COALESCE(rp.valid_num_count, 0) + COALESCE(rawp.valid_num_count, 0))::double precision
              END AS avg_val,
              COALESCE(lv_tail.last_val, lv_rollup.last_val, lv_raw.last_val) AS last_val,
              LEAST(rp.first_ts_ms, rawp.first_ts_ms) AS first_ts_ms,
              GREATEST(rp.max_bucket_ms, rawp.last_ts_ms) AS last_ts_ms
            FROM target_tags tt
            LEFT JOIN rollup_per_tag rp ON rp.tag_id = tt.tag_id
            LEFT JOIN raw_per_tag rawp ON rawp.tag_id = tt.tag_id
            LEFT JOIN LATERAL (
              SELECT hs2.value_num AS last_val
              FROM public.hist_samples hs2
              WHERE rp.tag_id IS NOT NULL
                AND (rp.max_bucket_ms + $6::bigint) <= $3::bigint
                AND hs2.tag_id = tt.tag_id
                AND hs2.source_ts_ms >= (rp.max_bucket_ms + $6::bigint)
                AND hs2.source_ts_ms <= $3::bigint
                AND hs2.status_code = 0
                AND hs2.value_num IS NOT NULL
              ORDER BY hs2.source_ts_ms DESC
              LIMIT 1
            ) lv_tail ON true
            LEFT JOIN LATERAL (
              SELECT r2.last_val AS last_val
              FROM public.${chosenSpec.table} r2
              WHERE rp.tag_id IS NOT NULL
                AND r2.tag_id = tt.tag_id
                AND r2.bucket_ms >= $4::bigint
                AND r2.bucket_ms < $5::bigint
                AND r2.last_val IS NOT NULL
              ORDER BY r2.bucket_ms DESC
              LIMIT 1
            ) lv_rollup ON true
            LEFT JOIN LATERAL (
              SELECT hs3.value_num AS last_val
              FROM public.hist_samples hs3
              WHERE (rp.tag_id IS NULL OR $2::bigint < rp.first_ts_ms)
                AND hs3.tag_id = tt.tag_id
                AND hs3.source_ts_ms >= $2::bigint
                AND hs3.source_ts_ms <= CASE WHEN rp.tag_id IS NULL THEN $3::bigint ELSE (rp.first_ts_ms - 1) END
                AND hs3.status_code = 0
                AND hs3.value_num IS NOT NULL
              ORDER BY hs3.source_ts_ms DESC
              LIMIT 1
            ) lv_raw ON true
            WHERE rp.tag_id IS NOT NULL OR rawp.tag_id IS NOT NULL
          ),
          coverage_stats AS (
            SELECT
              COUNT(*)::int AS total_evaluated_tags,
              COUNT(*) FILTER (WHERE bad_samples > 0)::int AS total_bad_tags,
              COUNT(*) FILTER (WHERE uncertain_samples > 0)::int AS total_uncertain_tags,
              COUNT(*) FILTER (WHERE used_rollup)::int AS cov_rollup_tags,
              COUNT(*) FILTER (WHERE used_raw_fallback)::int AS cov_raw_fallback_tags,
              COALESCE(BOOL_OR(used_raw_tail), false) AS cov_tail_raw_included
            FROM per_tag
          ),
          grouped AS (
            ${groupedCteSql}
          )
          SELECT
            g.*,
            COUNT(*) OVER()::int AS total_groups,
            cs.total_evaluated_tags,
            cs.total_bad_tags,
            cs.total_uncertain_tags,
            cs.cov_rollup_tags,
            cs.cov_raw_fallback_tags,
            cs.cov_tail_raw_included
          FROM grouped g
          CROSS JOIN coverage_stats cs
          ORDER BY ${orderBySql}
          LIMIT $7
          `,
          hybParams,
        );
      }

      let qualityGaps = [];
      if (auxTables.hist_quality_gaps) {
        const gapParams = [pid, startMs, endMs];
        const gapTagWhere = ['ct.project_id = $1', 'ct.deleted_at_ms IS NULL'];
        appendSqlTagScope(gapParams, gapTagWhere, scope, { tagAlias: 'ct', assetAlias: 'can' });

        const gapsRes = await client.query(
          `
          SELECT
            g.id,
            g.project_id,
            g.device_id,
            d.device_key,
            d.display_name AS device_name,
            g.gap_start_ms,
            g.gap_end_ms,
            g.reason_code
          FROM public.hist_quality_gaps g
          LEFT JOIN public.core_devices d
            ON d.id = g.device_id
           AND d.project_id = g.project_id
           AND d.deleted_at_ms IS NULL
          WHERE g.project_id = $1
            AND g.gap_start_ms <= $3::bigint
            AND (g.gap_end_ms IS NULL OR g.gap_end_ms >= $2::bigint)
            AND (
              g.device_id IS NULL
              OR (
                d.id IS NOT NULL
                AND g.device_id IN (
                  SELECT DISTINCT ct.device_id
                  FROM public.core_tags ct
                  JOIN public.core_devices cd
                    ON cd.id = ct.device_id
                   AND cd.project_id = $1
                   AND cd.deleted_at_ms IS NULL
                  LEFT JOIN public.core_asset_nodes can
                    ON can.id = COALESCE(ct.asset_node_id, cd.asset_node_id)
                   AND can.project_id = $1
                   AND can.deleted_at_ms IS NULL
                  WHERE ${gapTagWhere.join(' AND ')}
                )
              )
            )
          ORDER BY g.gap_start_ms DESC, g.id DESC
          `,
          gapParams,
        );

        qualityGaps = gapsRes.rows.map((row) => ({
          id: Number(row.id),
          projectId: String(row.project_id),
          deviceId: toNullableString(row.device_id),
          deviceKey: toNullableString(row.device_key),
          deviceName: toNullableString(row.device_name),
          gapStartMs: Number(row.gap_start_ms),
          gapEndMs:
            row.gap_end_ms === null || row.gap_end_ms === undefined
              ? null
              : Number(row.gap_end_ms),
          reasonCode: String(row.reason_code),
        }));
      }

      const firstRow = summaryRes.rows[0] || null;
      const totalGroups = firstRow ? Number(firstRow.total_groups) : 0;
      const totalEvaluatedTags = firstRow ? Number(firstRow.total_evaluated_tags ?? 0) : 0;
      const badTagCount = firstRow ? Number(firstRow.total_bad_tags ?? 0) : 0;
      const uncertainTagCount = firstRow ? Number(firstRow.total_uncertain_tags ?? 0) : 0;
      const coverage = {
        rollupTagCount: firstRow ? Number(firstRow.cov_rollup_tags ?? 0) : 0,
        rawFallbackTagCount: firstRow ? Number(firstRow.cov_raw_fallback_tags ?? 0) : 0,
        tailRawIncluded: firstRow ? Boolean(firstRow.cov_tail_raw_included) : false,
      };

      const items = summaryRes.rows.map((row) => {
        const hasMixedUnits = Boolean(row.has_mixed_units);
        const unitsPresent = Array.isArray(row.units_present)
          ? row.units_present.map(String)
          : [];
        return {
          groupKey: String(row.group_key),
          groupLabel: String(row.group_label),
          tagId: row.tag_id === null || row.tag_id === undefined ? null : Number(row.tag_id),
          tagKey: toNullableString(row.tag_key),
          unit: hasMixedUnits ? null : toNullableString(row.unit),
          hasMixedUnits,
          unitsPresent,
          deviceId: toNullableString(row.device_id),
          deviceKey: toNullableString(row.device_key),
          deviceName: toNullableString(row.device_name),
          assetNodeId: toNullableString(row.asset_node_id),
          assetPath: toNullableString(row.asset_path),
          assetName: toNullableString(row.asset_name),
          tagCount: Number(row.tag_count),
          validTagCount: Number(row.valid_tag_count ?? 0),
          totalSamples: Number(row.total_samples),
          goodSamples: Number(row.good_samples),
          uncertainSamples: Number(row.uncertain_samples),
          badSamples: Number(row.bad_samples),
          minVal: hasMixedUnits ? null : toNullableNumber(row.min_val),
          maxVal: hasMixedUnits ? null : toNullableNumber(row.max_val),
          avgVal: hasMixedUnits ? null : toNullableNumber(row.avg_val),
          sumVal: hasMixedUnits ? null : toNullableNumber(row.sum_val),
          sumOfTagAvg: hasMixedUnits ? null : toNullableNumber(row.sum_of_tag_avg),
          sumOfTagLast: hasMixedUnits ? null : toNullableNumber(row.sum_of_tag_last),
          lastVal: hasMixedUnits ? null : toNullableNumber(row.last_val),
          firstTsMs:
            row.first_ts_ms === null || row.first_ts_ms === undefined
              ? null
              : Number(row.first_ts_ms),
          lastTsMs:
            row.last_ts_ms === null || row.last_ts_ms === undefined
              ? null
              : Number(row.last_ts_ms),
        };
      });

      return {
        moduleInstalled: true,
        projectId: pid,
        fromMs: startMs,
        toMs: endMs,
        groupBy: resolvedGroupBy,
        resolution: chosenResolution,
        sourceTable: chosenSourceTable,
        coverage,
        requestedTagCount,
        totalEvaluatedTags,
        badTagCount,
        uncertainTagCount,
        totalGroups,
        items,
        qualityGaps,
      };
    });
  }

  async function queryAlarmsSummary(
    projectId,
    {
      tagIds,
      allowedTagIds,
      deviceIds = null,
      assetNodeIds = null,
      scopeAll = false,
      fromMs = null,
      toMs = null,
      activeOnly = false,
      priority = null,
      limit = 100,
      nowMs = Date.now(),
    } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    const scope = resolveEvidenceScopeInput({
      tagIds,
      allowedTagIds,
      deviceIds,
      assetNodeIds,
      scopeAll,
    });
    const resolvedFromMs =
      fromMs === null || fromMs === undefined ? null : assertFiniteMs(fromMs, 'fromMs');
    const resolvedToMs =
      toMs === null || toMs === undefined ? null : assertFiniteMs(toMs, 'toMs');
    const referenceNowMs = assertFiniteMs(nowMs, 'nowMs');
    if (resolvedFromMs !== null && resolvedToMs !== null && resolvedFromMs > resolvedToMs) {
      throw new ValidationError(
        `fromMs (${resolvedFromMs}) must be <= toMs (${resolvedToMs}).`,
        { code: 'INVALID_TIME_RANGE', field: 'fromMs' },
      );
    }

    let resolvedPriority = null;
    if (priority !== null && priority !== undefined && String(priority).trim() !== '') {
      resolvedPriority = String(priority).trim().toUpperCase();
      if (!VALID_ALARM_PRIORITIES.has(resolvedPriority)) {
        throw new ValidationError(
          `priority must be one of: ${ALARM_PRIORITIES.join(', ')}.`,
          { code: 'INVALID_ALARM_PRIORITY', field: 'priority' },
        );
      }
    }

    const parsedLimit = assertBoundedLimit(limit, 'limit', MAX_QUERY_LIMIT);

    const emptyActiveSummary = {
      totalActive: 0,
      standingActiveCount: 0,
      unackRtnCount: 0,
      unackedCount: 0,
      chatteringCount: 0,
      suppressedCount: 0,
      shelvedCount: 0,
      byState: {
        UNACK_ACTIVE: 0,
        ACK_ACTIVE: 0,
        UNACK_RTN: 0,
        NORMAL: 0,
      },
      byPriority: {
        CRITICAL: 0,
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0,
      },
      bySuppressionState: {
        NONE: 0,
        SHELVED: 0,
        SUPPRESSED_BY_DESIGN: 0,
        OUT_OF_SERVICE: 0,
      },
    };

    const emptyEventSummary = {
      totalEvents: 0,
      unackedEvents: 0,
      unclearedEvents: 0,
      byPriority: {
        CRITICAL: 0,
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0,
      },
    };

    return runReadOnlyTx(async (client) => {
      const requestedTagCount = await countScopedTagsSql(client, pid, scope);
      const mod = await checkModuleAvailability(client, pid, 'mod_alarms', [
        'alarm_rules',
        'alarm_active_state',
        'alarm_events',
      ]);

      if (!mod.available) {
        return {
          moduleInstalled: false,
          moduleKey: 'mod_alarms',
          reason: mod.reason,
          projectId: pid,
          fromMs: resolvedFromMs,
          toMs: resolvedToMs,
          activeOnly: Boolean(activeOnly),
          priority: resolvedPriority,
          requestedTagCount,
          activeSummary: emptyActiveSummary,
          activeAlarms: [],
          eventSummary: emptyEventSummary,
          events: [],
        };
      }

      if (scope.empty || requestedTagCount === 0) {
        return {
          moduleInstalled: true,
          projectId: pid,
          fromMs: resolvedFromMs,
          toMs: resolvedToMs,
          activeOnly: Boolean(activeOnly),
          priority: resolvedPriority,
          requestedTagCount: 0,
          activeSummary: emptyActiveSummary,
          activeAlarms: [],
          eventSummary: emptyEventSummary,
          events: [],
        };
      }

      // 1. Active / non-normal / actively suppressed / chattering ISA-18.2 states + exact aggregate totals
      const activeParams = [pid, referenceNowMs];
      const activeShelfExpr = `(s.suppression_state = 'SHELVED' AND (s.shelved_until_ms IS NULL OR s.shelved_until_ms > $2::bigint))`;
      const activeSuppressedExpr = `(${activeShelfExpr} OR s.suppression_state IN ('SUPPRESSED_BY_DESIGN', 'OUT_OF_SERVICE'))`;
      const activeWhere = [
        'r.project_id = $1',
        `(s.state <> 'NORMAL' OR ${activeSuppressedExpr} OR s.is_chattering = true)`,
      ];
      appendSqlTagScope(activeParams, activeWhere, scope);
      if (resolvedPriority) {
        activeParams.push(resolvedPriority);
        activeWhere.push(`r.priority = $${activeParams.length}`);
      }

      const activeCountsRes = await client.query(
        `
        SELECT
          COUNT(*) FILTER (WHERE s.state IN ('UNACK_ACTIVE', 'ACK_ACTIVE', 'UNACK_RTN'))::int AS total_active,
          COUNT(*) FILTER (WHERE s.state IN ('UNACK_ACTIVE', 'ACK_ACTIVE'))::int AS standing_active_count,
          COUNT(*) FILTER (WHERE s.state = 'UNACK_RTN')::int AS unack_rtn_count,
          COUNT(*) FILTER (WHERE s.state IN ('UNACK_ACTIVE', 'UNACK_RTN'))::int AS unacked_count,
          COUNT(*) FILTER (WHERE s.is_chattering = true)::int AS chattering_count,
          COUNT(*) FILTER (WHERE ${activeSuppressedExpr})::int AS suppressed_count,
          COUNT(*) FILTER (WHERE ${activeShelfExpr})::int AS shelved_count,
          COUNT(*) FILTER (WHERE s.state = 'UNACK_ACTIVE')::int AS state_unack_active,
          COUNT(*) FILTER (WHERE s.state = 'ACK_ACTIVE')::int AS state_ack_active,
          COUNT(*) FILTER (WHERE s.state = 'UNACK_RTN')::int AS state_unack_rtn,
          COUNT(*) FILTER (WHERE s.state = 'NORMAL')::int AS state_normal,
          COUNT(*) FILTER (WHERE s.state <> 'NORMAL' AND r.priority = 'CRITICAL')::int AS prio_critical,
          COUNT(*) FILTER (WHERE s.state <> 'NORMAL' AND r.priority = 'HIGH')::int AS prio_high,
          COUNT(*) FILTER (WHERE s.state <> 'NORMAL' AND r.priority = 'MEDIUM')::int AS prio_medium,
          COUNT(*) FILTER (WHERE s.state <> 'NORMAL' AND r.priority = 'LOW')::int AS prio_low,
          COUNT(*) FILTER (WHERE NOT ${activeSuppressedExpr})::int AS supp_none,
          COUNT(*) FILTER (WHERE ${activeShelfExpr})::int AS supp_shelved,
          COUNT(*) FILTER (WHERE s.suppression_state = 'SUPPRESSED_BY_DESIGN')::int AS supp_by_design,
          COUNT(*) FILTER (WHERE s.suppression_state = 'OUT_OF_SERVICE')::int AS supp_out_of_service
        FROM public.alarm_active_state s
        JOIN public.alarm_rules r
          ON r.id = s.rule_id
        JOIN public.core_tags t
          ON t.tag_id = r.tag_id
         AND t.project_id = r.project_id
         AND t.deleted_at_ms IS NULL
        JOIN public.core_devices d
          ON d.id = t.device_id
         AND d.project_id = r.project_id
         AND d.deleted_at_ms IS NULL
        LEFT JOIN public.core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        WHERE ${activeWhere.join(' AND ')}
        `,
        activeParams,
      );

      const ac = activeCountsRes.rows[0] || {};
      const activeSummary = {
        totalActive: Number(ac.total_active ?? 0),
        standingActiveCount: Number(ac.standing_active_count ?? 0),
        unackRtnCount: Number(ac.unack_rtn_count ?? 0),
        unackedCount: Number(ac.unacked_count ?? 0),
        chatteringCount: Number(ac.chattering_count ?? 0),
        suppressedCount: Number(ac.suppressed_count ?? 0),
        shelvedCount: Number(ac.shelved_count ?? 0),
        byState: {
          UNACK_ACTIVE: Number(ac.state_unack_active ?? 0),
          ACK_ACTIVE: Number(ac.state_ack_active ?? 0),
          UNACK_RTN: Number(ac.state_unack_rtn ?? 0),
          NORMAL: Number(ac.state_normal ?? 0),
        },
        byPriority: {
          CRITICAL: Number(ac.prio_critical ?? 0),
          HIGH: Number(ac.prio_high ?? 0),
          MEDIUM: Number(ac.prio_medium ?? 0),
          LOW: Number(ac.prio_low ?? 0),
        },
        bySuppressionState: {
          NONE: Number(ac.supp_none ?? 0),
          SHELVED: Number(ac.supp_shelved ?? 0),
          SUPPRESSED_BY_DESIGN: Number(ac.supp_by_design ?? 0),
          OUT_OF_SERVICE: Number(ac.supp_out_of_service ?? 0),
        },
      };

      const activeListParams = [...activeParams, parsedLimit];
      const activeLimitIdx = activeListParams.length;
      const activeListRes = await client.query(
        `
        SELECT
          r.id AS rule_id,
          s.active_event_id,
          r.tag_id,
          t.tag_key,
          d.device_key,
          d.display_name AS device_name,
          an.node_path AS asset_path,
          r.rule_name,
          r.alarm_class,
          r.alarm_group,
          r.limit_type,
          r.priority,
          s.state,
          CASE
            WHEN s.suppression_state = 'SHELVED'
             AND s.shelved_until_ms IS NOT NULL
             AND s.shelved_until_ms <= $2::bigint
            THEN 'NONE'
            ELSE s.suppression_state
          END AS effective_suppression_state,
          s.is_chattering,
          s.chatter_count,
          s.shelved_until_ms,
          s.updated_at_ms,
          ae.trigger_value,
          ae.raised_at_ms,
          ae.acked_at_ms
        FROM public.alarm_active_state s
        JOIN public.alarm_rules r
          ON r.id = s.rule_id
        JOIN public.core_tags t
          ON t.tag_id = r.tag_id
         AND t.project_id = r.project_id
         AND t.deleted_at_ms IS NULL
        JOIN public.core_devices d
          ON d.id = t.device_id
         AND d.project_id = r.project_id
         AND d.deleted_at_ms IS NULL
        LEFT JOIN public.core_asset_nodes an
          ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN public.alarm_events ae
          ON ae.id = s.active_event_id
        WHERE ${activeWhere.join(' AND ')}
        ORDER BY
          CASE s.state
            WHEN 'UNACK_ACTIVE' THEN 1
            WHEN 'ACK_ACTIVE' THEN 2
            WHEN 'UNACK_RTN' THEN 3
            ELSE 4
          END ASC,
          CASE r.priority
            WHEN 'CRITICAL' THEN 1
            WHEN 'HIGH' THEN 2
            WHEN 'MEDIUM' THEN 3
            WHEN 'LOW' THEN 4
            ELSE 5
          END ASC,
          s.updated_at_ms DESC,
          r.id ASC
        LIMIT $${activeLimitIdx}
        `,
        activeListParams,
      );

      const activeAlarms = activeListRes.rows.map((row) => ({
        ruleId: String(row.rule_id),
        activeEventId: toNullableString(row.active_event_id),
        tagId: Number(row.tag_id),
        tagKey: String(row.tag_key),
        deviceKey: String(row.device_key),
        deviceName: String(row.device_name),
        assetPath: toNullableString(row.asset_path),
        ruleName: String(row.rule_name),
        alarmClass: String(row.alarm_class),
        alarmGroup: String(row.alarm_group),
        limitType: String(row.limit_type),
        priority: String(row.priority),
        state: String(row.state),
        suppressionState: String(row.effective_suppression_state),
        isChattering: Boolean(row.is_chattering),
        chatterCount: Number(row.chatter_count ?? 0),
        shelvedUntilMs:
          row.shelved_until_ms === null || row.shelved_until_ms === undefined
            ? null
            : Number(row.shelved_until_ms),
        triggerValue: toNullableString(row.trigger_value),
        raisedAtMs:
          row.raised_at_ms === null || row.raised_at_ms === undefined
            ? null
            : Number(row.raised_at_ms),
        ackedAtMs:
          row.acked_at_ms === null || row.acked_at_ms === undefined
            ? null
            : Number(row.acked_at_ms),
        updatedAtMs: Number(row.updated_at_ms),
      }));

      // 2. Historical alarm events in [fromMs, toMs] + exact totals (skipped when activeOnly=true)
      let eventSummary = emptyEventSummary;
      let events = [];

      if (!activeOnly) {
        const evtParams = [pid];
        const evtWhere = ['e.project_id = $1'];
        appendSqlTagScope(evtParams, evtWhere, scope);
        if (resolvedFromMs !== null) {
          evtParams.push(resolvedFromMs);
          evtWhere.push(`e.raised_at_ms >= $${evtParams.length}::bigint`);
        }
        if (resolvedToMs !== null) {
          evtParams.push(resolvedToMs);
          evtWhere.push(`e.raised_at_ms <= $${evtParams.length}::bigint`);
        }
        if (resolvedPriority) {
          evtParams.push(resolvedPriority);
          evtWhere.push(`e.priority = $${evtParams.length}`);
        }

        const evtCountsRes = await client.query(
          `
          SELECT
            COUNT(*)::int AS total_events,
            COUNT(*) FILTER (WHERE e.acked_at_ms IS NULL)::int AS unacked_events,
            COUNT(*) FILTER (WHERE e.cleared_at_ms IS NULL)::int AS uncleared_events,
            COUNT(*) FILTER (WHERE e.priority = 'CRITICAL')::int AS prio_critical,
            COUNT(*) FILTER (WHERE e.priority = 'HIGH')::int AS prio_high,
            COUNT(*) FILTER (WHERE e.priority = 'MEDIUM')::int AS prio_medium,
            COUNT(*) FILTER (WHERE e.priority = 'LOW')::int AS prio_low
          FROM public.alarm_events e
          JOIN public.core_tags t
            ON t.tag_id = e.tag_id
           AND t.project_id = e.project_id
           AND t.deleted_at_ms IS NULL
          JOIN public.core_devices d
            ON d.id = t.device_id
           AND d.project_id = e.project_id
           AND d.deleted_at_ms IS NULL
          LEFT JOIN public.core_asset_nodes an
            ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
           AND an.project_id = $1
           AND an.deleted_at_ms IS NULL
          WHERE ${evtWhere.join(' AND ')}
          `,
          evtParams,
        );

        const ec = evtCountsRes.rows[0] || {};
        eventSummary = {
          totalEvents: Number(ec.total_events ?? 0),
          unackedEvents: Number(ec.unacked_events ?? 0),
          unclearedEvents: Number(ec.uncleared_events ?? 0),
          byPriority: {
            CRITICAL: Number(ec.prio_critical ?? 0),
            HIGH: Number(ec.prio_high ?? 0),
            MEDIUM: Number(ec.prio_medium ?? 0),
            LOW: Number(ec.prio_low ?? 0),
          },
        };

        const evtListParams = [...evtParams, parsedLimit];
        const evtLimitIdx = evtListParams.length;
        const evtListRes = await client.query(
          `
          SELECT
            e.id,
            e.rule_id,
            e.tag_id,
            t.tag_key,
            d.device_key,
            d.display_name AS device_name,
            an.node_path AS asset_path,
            e.rule_name_snapshot,
            e.alarm_class,
            e.limit_type,
            e.priority,
            e.trigger_value,
            e.raised_at_ms,
            e.cleared_at_ms,
            e.acked_at_ms,
            e.ack_note,
            e.source
          FROM public.alarm_events e
          JOIN public.core_tags t
            ON t.tag_id = e.tag_id
           AND t.project_id = e.project_id
           AND t.deleted_at_ms IS NULL
          JOIN public.core_devices d
            ON d.id = t.device_id
           AND d.project_id = e.project_id
           AND d.deleted_at_ms IS NULL
          LEFT JOIN public.core_asset_nodes an
            ON an.id = COALESCE(t.asset_node_id, d.asset_node_id)
           AND an.project_id = $1
           AND an.deleted_at_ms IS NULL
          WHERE ${evtWhere.join(' AND ')}
          ORDER BY e.raised_at_ms DESC, e.id DESC
          LIMIT $${evtLimitIdx}
          `,
          evtListParams,
        );

        events = evtListRes.rows.map((row) => ({
          id: String(row.id),
          ruleId: String(row.rule_id),
          tagId: Number(row.tag_id),
          tagKey: String(row.tag_key),
          deviceKey: String(row.device_key),
          deviceName: String(row.device_name),
          assetPath: toNullableString(row.asset_path),
          ruleName: String(row.rule_name_snapshot),
          alarmClass: String(row.alarm_class),
          limitType: String(row.limit_type),
          priority: String(row.priority),
          triggerValue: toNullableString(row.trigger_value),
          raisedAtMs: Number(row.raised_at_ms),
          clearedAtMs:
            row.cleared_at_ms === null || row.cleared_at_ms === undefined
              ? null
              : Number(row.cleared_at_ms),
          ackedAtMs:
            row.acked_at_ms === null || row.acked_at_ms === undefined
              ? null
              : Number(row.acked_at_ms),
          ackNote: toNullableString(row.ack_note),
          source: String(row.source),
        }));
      }

      return {
        moduleInstalled: true,
        projectId: pid,
        fromMs: resolvedFromMs,
        toMs: resolvedToMs,
        activeOnly: Boolean(activeOnly),
        priority: resolvedPriority,
        requestedTagCount,
        activeSummary,
        activeAlarms,
        eventSummary,
        events,
      };
    });
  }

  async function queryDevicesInventory(
    projectId,
    { allowedTagIds = null, tagIds = null, assetNodeId = null } = {},
  ) {
    const pid = assertUuid(projectId, 'projectId');
    let scopedTagIds = null;
    if (allowedTagIds !== null && allowedTagIds !== undefined) {
      scopedTagIds =
        tagIds !== null && tagIds !== undefined
          ? resolveEntitledTagIds({ tagIds, allowedTagIds })
          : normalizeOptionalTagIdList(allowedTagIds, 'allowedTagIds');
    } else if (tagIds !== null && tagIds !== undefined) {
      scopedTagIds = normalizeOptionalTagIdList(tagIds, 'tagIds');
    }

    const resolvedAssetNodeId = toOptionalUuid(assetNodeId, 'assetNodeId');

    if (scopedTagIds && scopedTagIds.length === 0) {
      return {
        projectId: pid,
        totalDevices: 0,
        totalEntitledTags: 0,
        items: [],
      };
    }

    return runReadOnlyTx(async (client) => {
      const params = [pid];
      const deviceWhere = ['d.project_id = $1', 'd.deleted_at_ms IS NULL'];

      let tagJoinFilter = '';
      let havingClause = '';
      if (scopedTagIds) {
        params.push(scopedTagIds);
        tagJoinFilter = `AND t.tag_id = ANY($${params.length}::bigint[])`;
        havingClause = 'HAVING COUNT(t.tag_id) > 0';
      }

      if (resolvedAssetNodeId) {
        params.push(resolvedAssetNodeId);
        const assetIdx = params.length;
        deviceWhere.push(`(
          an.id = $${assetIdx}::uuid
          OR EXISTS (
            SELECT 1
            FROM public.core_asset_nodes filter_an
            WHERE filter_an.project_id = $1
              AND filter_an.deleted_at_ms IS NULL
              AND filter_an.id = $${assetIdx}::uuid
              AND an.node_path IS NOT NULL
              AND (
                an.node_path = filter_an.node_path
                OR LEFT(an.node_path, LENGTH(filter_an.node_path) + 1) = filter_an.node_path || '/'
              )
          )
        )`);
      }

      const res = await client.query(
        `
        SELECT
          d.id AS device_id,
          d.device_key,
          d.display_name,
          d.device_type,
          d.brand,
          d.model,
          d.protocol_code,
          d.transport_kind,
          d.enabled,
          d.config_status,
          an.id AS asset_node_id,
          an.node_path AS asset_path,
          an.name AS asset_name,
          an.node_type AS asset_type,
          COUNT(t.tag_id)::int AS entitled_tag_count
        FROM public.core_devices d
        LEFT JOIN public.core_asset_nodes an
          ON an.id = d.asset_node_id
         AND an.project_id = $1
         AND an.deleted_at_ms IS NULL
        LEFT JOIN public.core_tags t
          ON t.device_id = d.id
         AND t.project_id = d.project_id
         AND t.deleted_at_ms IS NULL
         ${tagJoinFilter}
        WHERE ${deviceWhere.join(' AND ')}
        GROUP BY
          d.id, d.device_key, d.display_name, d.device_type, d.brand, d.model,
          d.protocol_code, d.transport_kind, d.enabled, d.config_status,
          an.id, an.node_path, an.name, an.node_type
        ${havingClause}
        ORDER BY d.device_key ASC, d.id ASC
        `,
        params,
      );

      let totalEntitledTags = 0;
      const items = res.rows.map((row) => {
        const count = Number(row.entitled_tag_count ?? 0);
        totalEntitledTags += count;
        return {
          deviceId: String(row.device_id),
          deviceKey: String(row.device_key),
          displayName: String(row.display_name),
          deviceType: toNullableString(row.device_type),
          brand: toNullableString(row.brand),
          model: toNullableString(row.model),
          protocolCode: String(row.protocol_code),
          transportKind: String(row.transport_kind),
          enabled: Boolean(row.enabled),
          configStatus: String(row.config_status),
          assetNodeId: toNullableString(row.asset_node_id),
          assetPath: toNullableString(row.asset_path),
          assetName: toNullableString(row.asset_name),
          assetType: toNullableString(row.asset_type),
          entitledTagCount: count,
        };
      });

      return {
        projectId: pid,
        totalDevices: items.length,
        totalEntitledTags,
        items,
      };
    });
  }

  /**
   * Unified strictly-typed Read-Only Evidence dispatcher.
   * Never accepts raw SQL; routes only to allowlisted read-only evidence queries.
   * Always enforces `allowedTagIds` fail-closed when provided (including empty `[]`).
   */
  async function queryEvidenceReadOnly(projectId, kind, params = {}) {
    const resolvedKind = String(kind || '').trim().toLowerCase();
    if (!EVIDENCE_DISPATCH_KINDS.has(resolvedKind)) {
      throw new ValidationError(
        `Unsupported evidence query kind "${kind}"; expected one of: ${Array.from(EVIDENCE_DISPATCH_KINDS).join(', ')}.`,
        { code: 'INVALID_EVIDENCE_KIND', field: 'kind' },
      );
    }

    if (resolvedKind === 'latest') {
      return queryLatestValues(projectId, params);
    }
    if (resolvedKind === 'history') {
      return queryHistorySummary(projectId, params);
    }
    if (resolvedKind === 'alarms') {
      return queryAlarmsSummary(projectId, params);
    }
    return queryDevicesInventory(projectId, params);
  }

  return {
    // Provider settings
    saveProviderSettings,
    recordTestResult,
    clearProviderSettings,
    countOtherProjectSettings,
    getProviderSettings,
    // Tag knowledge & full-tag catalog RAG
    upsertTagKnowledge,
    listTagKnowledge,
    clearTagKnowledge,
    searchTagKnowledge,
    searchProjectCatalog,
    // Conversations & audited messages
    createConversation,
    getConversation,
    listConversations,
    deleteConversations,
    appendMessage,
    listMessages,
    // Read-only enterprise evidence queries
    queryLatestValues,
    queryHistorySummary,
    queryAlarmsSummary,
    queryDevicesInventory,
    queryEvidenceReadOnly,
  };
}
