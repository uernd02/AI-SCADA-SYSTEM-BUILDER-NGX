// Application use-case: WinCC-style PLC Coordination / Handshake orchestration.
// Depends ONLY on pure domain logic and injected repository / port / helper contracts.

import {
  DEFAULT_HANDSHAKE_CONFIG,
  evaluateHandshakePoll,
  validateHandshakeConfig,
} from '../domain/plcHandshakeDomain.mjs';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildTagMapFromSnapshot(snapshot) {
  const map = new Map();
  const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (t && typeof t.tag === 'string' && t.tag.trim()) {
      map.set(t.tag.trim(), t);
    }
  }
  return map;
}

/**
 * Create the PLC Handshake configuration and runtime execution use-cases.
 */
export function createPlcHandshakeUseCase({ repository, handshakeRepo, ports, helpers }) {
  const {
    createError,
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
    assertNotDownloading,
  } = helpers;

  function loadEffectiveConfig(projectId, templateId) {
    const stored = handshakeRepo.getConfig(projectId, templateId);
    if (!stored) {
      return { ...DEFAULT_HANDSHAKE_CONFIG, updatedBy: '', updatedAt: null };
    }
    return {
      ...DEFAULT_HANDSHAKE_CONFIG,
      ...stored.config,
      enabled: stored.enabled === true,
      updatedBy: stored.updatedBy || '',
      updatedAt: stored.updatedAt || null,
    };
  }

  function getHandshakeConfig(projectId, templateId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const tid = String(templateId || '').trim();

    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    return {
      ok: true,
      projectId: pid,
      templateId: tid,
      config: loadEffectiveConfig(pid, tid),
    };
  }

  async function saveHandshakeConfig(projectId, templateId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'manage_templates');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const tid = String(templateId || '').trim();

    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    assertNotDownloading(pid, tid, 'update PLC handshake config');

    const ctx = await collectTagsContext(pid, { deviceFilter: auth.deviceFilter });
    const rawConfig = payload.config && typeof payload.config === 'object' ? payload.config : payload;

    const validation = validateHandshakeConfig(rawConfig, {
      writableTagMap: ctx.writableTagMap,
      allTagMap: ctx.allTagMap,
    });
    if (!validation.ok) {
      throw createError(400, validation.errors.join(' '), {
        code: 'INVALID_HANDSHAKE_CONFIG',
        errors: validation.errors,
      });
    }

    const norm = validation.normalized;
    if (norm.enabled && ctx.entitlementsEnforced) {
      for (const tagName of [norm.dataRecordNumberTag, norm.jobTriggerTag].filter(Boolean)) {
        if (!ports.entitlement.isTagEnabled(pid, tagName)) {
          throw createError(403, `Handshake tag "${tagName}" is disabled for Recipes by project entitlement.`, {
            code: 'TAG_NOT_ENTITLED',
            tagName,
          });
        }
      }
    }

    const nowIso = new Date().toISOString();
    const saved = handshakeRepo.upsertConfig(pid, tid, {
      enabled: norm.enabled,
      config: norm,
      updatedBy: actor,
      updatedAt: nowIso,
    });

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_HANDSHAKE_CONFIG_UPDATED',
      severity: 'INFO',
      actor,
      target: template.name,
      detail: `Updated PLC handshake config for template "${template.name}" (enabled=${norm.enabled})`,
      metadata: { templateId: tid, enabled: norm.enabled, role },
    });

    return {
      ok: true,
      projectId: pid,
      templateId: tid,
      config: {
        ...DEFAULT_HANDSHAKE_CONFIG,
        ...saved.config,
        enabled: saved.enabled,
        updatedBy: saved.updatedBy,
        updatedAt: saved.updatedAt,
      },
    };
  }

  /**
   * Execute WinCC-style DRN -> JobTrigger -> Poll(Ack/Error) -> ResetTrigger handshake.
   * Returns a structured outcome object; never throws on PLC timeout/error so caller logs audit accurately.
   */
  async function executePlcHandshake({ projectId, template, recipe, dataRecordNumber, actor, ctx }) {
    const config = loadEffectiveConfig(projectId, template.id);
    if (!config.enabled) {
      return { enabled: false, ok: true, state: 'SKIPPED', durationMs: 0 };
    }

    const startMs = Date.now();
    let triggerWritten = false;
    let triggerMappingId = null;

    try {
      const drnTag = config.dataRecordNumberTag ? ctx.allTagMap.get(config.dataRecordNumberTag) : null;
      const trigTag = ctx.allTagMap.get(config.jobTriggerTag) || null;

      if (!trigTag) {
        return {
          enabled: true,
          ok: false,
          state: 'FAILED',
          durationMs: Math.max(0, Date.now() - startMs),
          reason: `Job trigger tag "${config.jobTriggerTag}" is not available in project tags.`,
        };
      }

      // Enforce redundancy write leadership for handshake tags
      for (const hTag of [drnTag, trigTag].filter(Boolean)) {
        const fence = ports.redundancy.assertWriteAllowed(projectId, hTag.deviceId || null);
        if (fence && fence.ok === false) {
          return {
            enabled: true,
            ok: false,
            state: 'FENCED',
            durationMs: Math.max(0, Date.now() - startMs),
            reason: fence.error || 'Handshake write fenced by HA redundancy policy.',
          };
        }
      }

      // 1. Write DataRecordNumber (if configured)
      if (drnTag) {
        const drnValue = Number.isFinite(Number(dataRecordNumber))
          ? Number(dataRecordNumber)
          : Number(recipe?.version ?? 1);
        await ports.tagGateway.writeTag({
          projectId,
          mappingId: drnTag.mappingId || drnTag.tag,
          value: drnValue,
          actor,
          source: 'recipes-handshake',
        });
      }

      // 2. Write JobTrigger
      triggerMappingId = trigTag.mappingId || trigTag.tag;
      await ports.tagGateway.writeTag({
        projectId,
        mappingId: triggerMappingId,
        value: config.jobTriggerValue,
        actor,
        source: 'recipes-handshake',
      });
      triggerWritten = true;

      // 3. Poll Ack & Error tags until ACKED, PLC_ERROR, or timeout
      const deadline = startMs + Number(config.timeoutMs || 5000);
      const pollMs = Math.max(100, Math.min(2000, Number(config.pollIntervalMs || 200)));
      let lastEval = { state: 'PENDING', reason: '' };

      while (true) {
        const snap = await ports.tagGateway.getLiveSnapshot(projectId);
        const liveMap = buildTagMapFromSnapshot(snap);
        const ackLive = liveMap.get(config.ackTag) || null;
        const errLive = config.errorTag ? (liveMap.get(config.errorTag) || null) : null;

        lastEval = evaluateHandshakePoll({
          config,
          ackTagLive: ackLive,
          errorTagLive: errLive,
        });

        if (lastEval.state === 'ACKED') {
          return {
            enabled: true,
            ok: true,
            state: 'ACKED',
            durationMs: Math.max(0, Date.now() - startMs),
            ackValue: lastEval.ackValue,
            reason: '',
          };
        }

        if (lastEval.state === 'PLC_ERROR') {
          return {
            enabled: true,
            ok: false,
            state: 'PLC_ERROR',
            durationMs: Math.max(0, Date.now() - startMs),
            errorValue: lastEval.errorValue,
            reason: lastEval.reason || 'PLC reported handshake error.',
          };
        }

        if (Date.now() >= deadline) {
          return {
            enabled: true,
            ok: false,
            state: lastEval.state === 'BAD_QUALITY' ? 'BAD_QUALITY' : 'TIMEOUT',
            durationMs: Math.max(0, Date.now() - startMs),
            ackValue: lastEval.ackValue,
            reason:
              lastEval.state === 'BAD_QUALITY'
                ? lastEval.reason
                : `Timed out after ${config.timeoutMs} ms waiting for PLC ack on "${config.ackTag}" == ${JSON.stringify(config.ackExpectedValue)}.`,
          };
        }

        const remaining = deadline - Date.now();
        await delay(Math.min(pollMs, Math.max(25, remaining)));
      }
    } catch (err) {
      return {
        enabled: true,
        ok: false,
        state: 'FAILED',
        durationMs: Math.max(0, Date.now() - startMs),
        reason: String(err?.message || err || 'PLC handshake execution error.'),
      };
    } finally {
      if (triggerWritten && config.resetTriggerAfterAck && triggerMappingId) {
        const resetValue = typeof config.jobTriggerValue === 'boolean' ? false : 0;
        try {
          await ports.tagGateway.writeTag({
            projectId,
            mappingId: triggerMappingId,
            value: resetValue,
            actor,
            source: 'recipes-handshake-reset',
          });
        } catch {
          // Best-effort trigger reset; primary handshake result is already captured.
        }
      }
    }
  }

  return {
    getHandshakeConfig,
    saveHandshakeConfig,
    executePlcHandshake,
  };
}
