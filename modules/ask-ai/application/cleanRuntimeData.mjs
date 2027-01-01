// Pure Ask AI Runtime Handover Cleanup Use Case.
// Imports ONLY domain/ and ports/ — ZERO DB, HTTP, or adapter imports.

import { CLEAN_MODES } from '../domain/contracts.mjs';
import { AskAiError } from '../domain/errors.mjs';
import { assertAdmin } from '../domain/policy.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';
import { assertDataPort } from '../ports/dataPort.mjs';
import { assertSecretPort } from '../ports/secretPort.mjs';

/**
 * Execute runtime handover cleanup (`telemetry` vs `factory`) with strict
 * admin authorization, explicit `confirm === true` guard, active-request check,
 * multi-project shared-key safety (`countOtherProjectSettings`), and admin session invalidation.
 */
export async function cleanRuntimeData({
  dataPort,
  secretPort,
  authPort = null,
  auditPort = null,
  projectId,
  actor,
  input,
  hasActiveRequests = () => false,
}) {
  assertDataPort(dataPort);
  assertSecretPort(secretPort);
  if (auditPort) assertAuditPort(auditPort);
  assertAdmin(actor, 'clean Ask AI runtime data');

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AskAiError('INVALID_INPUT', 'Cleanup payload must be a JSON object.', 400);
  }
  if (input.confirm !== true) {
    throw new AskAiError(
      'CONFIRM_REQUIRED',
      'Explicit confirmation (confirm: true) is required before cleaning runtime data.',
      400,
    );
  }

  const mode = typeof input.mode === 'string' ? input.mode.trim().toLowerCase() : '';
  if (!CLEAN_MODES.includes(mode)) {
    throw new AskAiError('INVALID_MODE', 'Choose telemetry or factory cleanup mode.', 400);
  }

  if (typeof hasActiveRequests === 'function' && hasActiveRequests()) {
    throw new AskAiError(
      'BUSY',
      'Wait for active Ask AI requests to complete before cleaning runtime data.',
      429,
    );
  }

  const keepNotes = typeof input.keepNotes === 'boolean' ? input.keepNotes : mode !== 'factory';
  const result = await dataPort.cleanRuntimeData(projectId, { mode, keepNotes });

  let secretKeyRemoved = false;
  let adminSessionsCleared = false;
  let adminTokenFileRemoved = false;

  if (mode === 'factory') {
    // C2: Only delete the shared installation `ngx-ai.key` if ZERO other projects have provider settings!
    const otherProjectSettingsCount = Number(
      (await dataPort.countOtherProjectSettings(projectId)) ?? 0,
    );
    if (otherProjectSettingsCount === 0) {
      secretKeyRemoved = Boolean(await secretPort.clear());
    }

    // M6(3): Invalidate all pre-handover in-memory admin sessions (and remove local admin token file if safe)
    if (authPort && typeof authPort.clearAdminSessions === 'function') {
      const authCleared = await authPort.clearAdminSessions({
        removeTokenFile: otherProjectSettingsCount === 0,
      });
      adminSessionsCleared = Boolean(authCleared?.sessionsCleared ?? true);
      adminTokenFileRemoved = Boolean(authCleared?.tokenFileRemoved ?? false);
    }
  }

  const cleared = {
    ...(result?.cleared || {}),
    secretKeyRemoved,
    adminSessionsCleared,
    adminTokenFileRemoved,
  };

  if (auditPort) {
    await auditPort.record({
      projectId,
      actor,
      action: 'ASK_AI_RUNTIME_CLEANED',
      result: 'SUCCESS',
      detail: `Ask AI runtime cleanup completed (mode=${mode}, keepNotes=${keepNotes}).`,
      metadata: { mode, keepNotes, cleared },
    });
  }

  return {
    mode,
    cleared,
    message:
      mode === 'factory'
        ? 'Factory reset complete. Test telemetry, AI conversations, tag knowledge, Agent Settings, and active admin sessions were cleared for client handover.'
        : 'Test telemetry, alarms, and AI conversations were cleared. Project configuration and Agent Settings were preserved.',
  };
}
