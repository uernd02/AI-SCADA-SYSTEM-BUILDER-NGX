// Pure Ask AI Conversation Listing & Live Entitlement-Redacted Replay Use Cases.
// Imports ONLY domain/ and ports/ — ZERO DB, HTTP, or adapter imports.

import { AskAiError, assertUuid, isUuid } from '../domain/errors.mjs';
import { assertOperationPermitted, redactRevokedMessages } from '../domain/policy.mjs';
import { assertDataPort } from '../ports/dataPort.mjs';

function resolveOwnerUserIdForActor(actor) {
  if (actor?.authMode === 'mod_auth') {
    if (!actor?.userId || !isUuid(actor.userId)) {
      throw new AskAiError('AUTH_REQUIRED', 'Authenticated session requires a valid user ID.', 401);
    }
    return String(actor.userId).trim();
  }
  return actor?.userId && isUuid(actor.userId) ? String(actor.userId).trim() : null;
}

/**
 * List conversations scoped strictly to the project and actor.
 * Explicitly passes `ownerUserId: null` for anonymous/standalone callers so PG/SQLite
 * match ONLY `owner_user_id IS NULL` (never leaking real users' private conversations!).
 */
export async function listConversations({
  dataPort,
  projectId,
  actor,
  limit = 100,
}) {
  assertDataPort(dataPort);
  assertOperationPermitted(actor, 'knowledge');

  const ownerUserId = resolveOwnerUserIdForActor(actor);
  const safeLimit = Number.isInteger(Number(limit)) && Number(limit) >= 1 ? Math.min(Number(limit), 500) : 100;

  const conversations = await dataPort.listConversations(projectId, {
    ownerUserId,
    limit: safeLimit,
  });

  return { conversations };
}

/**
 * Retrieve conversation messages with LIVE re-checked entitlement + RBAC redaction!
 * Any prior assistant message citing/evaluating a revoked tag, device, project scope,
 * or revoked feature (`historian`, `alarms`) is immediately redacted.
 */
export async function getMessages({
  dataPort,
  projectId,
  actor,
  conversationId,
  limit = 200,
}) {
  assertDataPort(dataPort);
  assertOperationPermitted(actor, 'knowledge');

  const cid = assertUuid(conversationId, 'conversationId');
  const ownerUserId = resolveOwnerUserIdForActor(actor);

  const conversation = await dataPort.getConversation(projectId, cid, { ownerUserId });
  if (!conversation) {
    throw new AskAiError('CONVERSATION_NOT_FOUND', 'Conversation not found in your project scope.', 404);
  }

  const safeLimit = Number.isInteger(Number(limit)) && Number(limit) >= 1 ? Math.min(Number(limit), 1000) : 200;

  // Live re-check of current entitlements & entitled devices BEFORE returning historical messages
  const [rawMessages, liveScope] = await Promise.all([
    dataPort.listMessages(projectId, cid, { ownerUserId, limit: safeLimit }),
    dataPort.getEntitledScope(projectId, actor),
  ]);

  const liveDevices = await dataPort.queryDevicesInventory(projectId, {
    allowedTagIds: liveScope.allowedTagIds,
    allowedTagKeys: liveScope.allowedTagKeys,
  });

  const allowedTagIdSet = Array.isArray(liveScope.allowedTagIds) ? new Set(liveScope.allowedTagIds) : null;
  const allowedTagKeySet = Array.isArray(liveScope.allowedTagKeys) ? new Set(liveScope.allowedTagKeys) : null;
  const allowedDeviceIdSet =
    allowedTagIdSet !== null || allowedTagKeySet !== null
      ? new Set((liveDevices?.items || []).map((d) => d.deviceId).filter(Boolean))
      : null;
  const allowedDeviceKeySet =
    allowedTagIdSet !== null || allowedTagKeySet !== null
      ? new Set((liveDevices?.items || []).map((d) => d.deviceKey).filter(Boolean))
      : null;

  const messages = redactRevokedMessages(rawMessages, {
    actor,
    allowedTagIdSet,
    allowedTagKeySet,
    allowedDeviceIdSet,
    allowedDeviceKeySet,
    liveTotalEntitledTagCount: liveScope.totalEntitledTagCount,
    liveEntitlementDigest: liveScope.entitlementDigest ?? null,
  });

  return {
    conversation,
    messages,
  };
}
