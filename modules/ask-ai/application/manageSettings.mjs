// Pure Ask AI Provider Settings, Model Listing, and Connection Testing Use Cases.
// Imports ONLY domain/ and ports/ — ZERO DB, HTTP, or adapter imports.

import {
  ALL_PROVIDERS,
  CLOUD_PROVIDERS,
  validateProviderSettingsInput,
} from '../domain/contracts.mjs';
import {
  AskAiError,
  isUuid,
  publicError,
  text,
} from '../domain/errors.mjs';
import { assertAdmin } from '../domain/policy.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';
import { assertDataPort } from '../ports/dataPort.mjs';
import { assertModelPort } from '../ports/modelPort.mjs';

function toSafePublicSettings(saved) {
  if (!saved) return null;
  return {
    provider: saved.provider,
    model: saved.model,
    hasKey: Boolean(saved.hasSecret ?? saved.hasKey ?? true),
    revision: Number(saved.revision ?? 1),
    testOk: saved.testOk === null || saved.testOk === undefined ? null : Boolean(saved.testOk),
    testedAtMs: saved.testedAtMs ?? null,
    testMessage: saved.testMessage ?? null,
    updatedAtMs: saved.updatedAtMs ?? null,
  };
}

/**
 * Return safe Ask AI module status (NEVER includes API keys or ciphertext).
 */
export async function getAskAiStatus({
  dataPort,
  projectId,
  actor,
  allowLocalProvider = false,
  configuredDbEngine = null,
  pgUnavailable = false,
}) {
  assertDataPort(dataPort);

  const [saved, scope] = await Promise.all([
    dataPort.getProviderSettings(projectId, { includeDecryptedSecret: false }),
    dataPort.getEntitledScope(projectId, actor),
  ]);
  const devicesInv = await dataPort.queryDevicesInventory(projectId, {
    allowedTagIds: scope?.allowedTagIds ?? null,
    allowedTagKeys: scope?.allowedTagKeys ?? null,
  });

  const mode = dataPort.getMode();
  const storageBackend = mode === 'pg' ? 'postgres' : 'sqlite';
  const resolvedConfiguredEngine =
    configuredDbEngine ||
    (typeof dataPort.getConfiguredDbEngine === 'function' ? dataPort.getConfiguredDbEngine() : null) ||
    storageBackend;
  const resolvedPgUnavailable = Boolean(
    pgUnavailable || (typeof dataPort.isPgUnavailable === 'function' && dataPort.isPgUnavailable()),
  );
  const pinRequired = actor?.authMode === 'standalone_readonly';

  return {
    mode,
    storageBackend,
    configuredDbEngine: resolvedConfiguredEngine,
    pgUnavailable: resolvedPgUnavailable,
    pinRequired,
    readOnly: true,
    admin: actor?.isAdmin === true,
    authMode: actor?.authMode || 'standalone_open',
    entitledTagCount: scope?.totalEntitledTagCount ?? 0,
    deviceCount: devicesInv?.totalDevices ?? 0,
    allowedProviders: allowLocalProvider ? [...ALL_PROVIDERS] : [...CLOUD_PROVIDERS],
    settings: toSafePublicSettings(saved),
  };
}

/**
 * Save provider settings.
 * - Admin-only.
 * - NEVER accepts client-supplied `testOk` / `revision` / `testMessage`!
 * - Supports secret-preserving model-only updates (which also invalidate `testOk = null`).
 */
export async function saveSettings({
  dataPort,
  auditPort = null,
  projectId,
  actor,
  input,
  allowLocalProvider = false,
}) {
  assertDataPort(dataPort);
  if (auditPort) assertAuditPort(auditPort);
  assertAdmin(actor, 'change Ask AI provider settings');

  // Strips any client-supplied testOk / revision / testedAtMs
  const validated = validateProviderSettingsInput(input, { allowLocalProvider });
  const existing = await dataPort.getProviderSettings(projectId, { includeDecryptedSecret: false });

  if (!validated.apiKey) {
    if (!existing) {
      throw new AskAiError('KEY_REQUIRED', 'Enter an API key for the selected provider.', 400);
    }
    if (existing.provider !== validated.provider) {
      throw new AskAiError(
        'KEY_REQUIRED',
        'Enter an API key when switching to a different AI provider.',
        400,
      );
    }
  }

  const updatedByUserId = actor?.userId && isUuid(actor.userId) ? actor.userId : null;
  const saved = await dataPort.saveProviderSettings(projectId, {
    provider: validated.provider,
    model: validated.model,
    apiKey: validated.apiKey ?? undefined,
    updatedByUserId,
    updatedAtMs: Date.now(),
  });

  if (auditPort) {
    await auditPort.record({
      projectId,
      actor,
      action: 'ASK_AI_SETTINGS_SAVED',
      result: 'SUCCESS',
      detail: `Saved Ask AI provider settings (${saved.provider}/${saved.model}, rev ${saved.revision}).`,
      metadata: {
        provider: saved.provider,
        model: saved.model,
        revision: saved.revision,
        keyUpdated: Boolean(validated.apiKey),
      },
    });
  }

  return {
    settings: toSafePublicSettings(saved),
    message: 'Settings saved. Test the connection to verify provider and model access.',
  };
}

/**
 * Load available JSON-capable models from the selected provider.
 * Admin-only. Accepts either a supplied API key or uses the saved secret for the same provider.
 */
export async function loadModels({
  dataPort,
  modelPort,
  auditPort = null,
  projectId,
  actor,
  input,
  allowLocalProvider = false,
  signal,
}) {
  assertDataPort(dataPort);
  assertModelPort(modelPort);
  if (auditPort) assertAuditPort(auditPort);
  assertAdmin(actor, 'list AI provider models');

  const allowedProviders = allowLocalProvider ? ALL_PROVIDERS : CLOUD_PROVIDERS;
  const provider = typeof input?.provider === 'string' ? input.provider.trim().toLowerCase() : '';
  if (!allowedProviders.includes(provider)) {
    throw new AskAiError(
      'INVALID_PROVIDER',
      allowLocalProvider
        ? 'Choose OpenAI, Gemini, or configured Local provider.'
        : 'Choose OpenAI or Gemini.',
      400,
    );
  }

  let apiKey = null;
  if (typeof input?.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = text(input.apiKey, 2000, 'API key');
  } else {
    const saved = await dataPort.getProviderSettings(projectId, { includeDecryptedSecret: true });
    if (saved && saved.provider === provider && saved.decryptedSecret) {
      apiKey = saved.decryptedSecret;
    } else if (provider !== 'local') {
      throw new AskAiError(
        'KEY_REQUIRED',
        'Enter an API key for the selected provider before loading models.',
        400,
      );
    }
  }

  const startedAt = Date.now();
  const models = await modelPort.listModels({ provider, apiKey }, signal);
  const latencyMs = Math.max(0, Date.now() - startedAt);

  if (auditPort) {
    await auditPort.record({
      projectId,
      actor,
      action: 'ASK_AI_MODELS_LISTED',
      result: 'SUCCESS',
      detail: `Loaded ${models.length} model(s) for provider ${provider}.`,
      metadata: { provider, modelCount: models.length, latencyMs },
    });
  }

  return { provider, models, latencyMs };
}

/**
 * Test the currently saved provider settings with atomic revision + updatedAtMs race guard.
 * Admin-only.
 */
export async function testSavedConnection({
  dataPort,
  modelPort,
  auditPort = null,
  projectId,
  actor,
  signal,
}) {
  assertDataPort(dataPort);
  assertModelPort(modelPort);
  if (auditPort) assertAuditPort(auditPort);
  assertAdmin(actor, 'test Ask AI provider connection');

  const saved = await dataPort.getProviderSettings(projectId, { includeDecryptedSecret: true });
  if (!saved || !saved.decryptedSecret) {
    throw new AskAiError(
      'NOT_CONFIGURED',
      'Save provider settings and API key before testing the connection.',
      409,
    );
  }

  const expectedRevision = Number(saved.revision ?? 1);
  const expectedUpdatedAtMs = Number(saved.updatedAtMs);
  const startedAt = Date.now();

  try {
    const resp = await modelPort.json(
      {
        provider: saved.provider,
        model: saved.model,
        apiKey: saved.decryptedSecret,
      },
      'Return JSON {"ok":true}. This is a connection test.',
      { test: true },
      signal,
    );
    const data = resp && typeof resp === 'object' && resp.data ? resp.data : resp;
    if (data?.ok !== true) {
      throw new AskAiError(
        'TEST_INVALID',
        'Model connected but did not return the required structured JSON response.',
        502,
      );
    }

    const latencyMs = Math.max(0, Date.now() - startedAt);
    const msg = `Connected. Provider authentication and model response verified (${latencyMs}ms).`;
    const updated = await dataPort.recordTestResult(projectId, {
      revision: expectedRevision,
      expectedUpdatedAtMs,
      testOk: true,
      testMessage: msg,
      testedAtMs: Date.now(),
    });

    const staleRaceSkipped = updated === null;
    const currentSettings = staleRaceSkipped
      ? await dataPort.getProviderSettings(projectId, { includeDecryptedSecret: false })
      : updated;

    if (auditPort) {
      await auditPort.record({
        projectId,
        actor,
        action: 'ASK_AI_CONNECTION_TESTED',
        result: staleRaceSkipped ? 'CONFLICT' : 'SUCCESS',
        detail: staleRaceSkipped
          ? 'Connection test completed, but settings changed concurrently; re-test required.'
          : msg,
        metadata: {
          provider: saved.provider,
          model: saved.model,
          revision: expectedRevision,
          testOk: !staleRaceSkipped,
          staleRaceSkipped,
          latencyMs,
        },
      });
    }

    if (staleRaceSkipped) {
      return {
        testOk: false,
        staleRaceSkipped: true,
        latencyMs,
        message: 'Settings were modified while the connection test was running. Please re-test the latest saved settings.',
        settings: toSafePublicSettings(currentSettings),
      };
    }

    return {
      testOk: true,
      staleRaceSkipped: false,
      latencyMs,
      message: msg,
      settings: toSafePublicSettings(currentSettings),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const pub = publicError(err);
    await dataPort
      .recordTestResult(projectId, {
        revision: expectedRevision,
        expectedUpdatedAtMs,
        testOk: false,
        testMessage: pub.message,
        testedAtMs: Date.now(),
      })
      .catch(() => {});

    if (auditPort) {
      await auditPort.record({
        projectId,
        actor,
        action: 'ASK_AI_CONNECTION_TESTED',
        result: 'FAILURE',
        detail: pub.message,
        metadata: {
          provider: saved.provider,
          model: saved.model,
          revision: expectedRevision,
          testOk: false,
          errorCode: pub.code,
          latencyMs,
        },
      });
    }

    throw err;
  }
}
