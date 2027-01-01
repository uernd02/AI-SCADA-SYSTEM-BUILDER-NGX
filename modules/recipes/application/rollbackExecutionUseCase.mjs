// Application use-case: Safe LIFO rollback after a PARTIAL or FAILED recipe download.
// Depends ONLY on pure domain logic and injected repository / port / helper contracts.

import { compareInterlock, verifyReadbackValue } from '../domain.mjs';
import { buildRollbackPlan } from '../domain/rollbackDomain.mjs';

/**
 * Create the rollback-execution use-case handler.
 */
export function createRollbackExecutionUseCase({ repository, ports, helpers }) {
  const {
    createError,
    randomId,
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
    assertDeviceAccess,
    acquireDownloadLock,
  } = helpers;

  async function rollbackExecution(projectId, executionId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'download');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const eid = String(executionId || '').trim();

    const sourceExec = repository.getExecution(pid, eid);
    if (!sourceExec) {
      throw createError(404, `Execution "${eid}" not found.`, { code: 'EXECUTION_NOT_FOUND' });
    }

    const template = repository.getTemplate(pid, sourceExec.templateId);
    if (!template) {
      throw createError(404, `Recipe template "${sourceExec.templateId}" not found.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    const releaseLock = acquireDownloadLock(pid, template.id, {
      recipeId: sourceExec.recipeId,
      actor,
      templateName: template.name,
    });

    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();

    try {
      const [ctx, alarmCheck] = await Promise.all([
        collectTagsContext(pid, { deviceFilter: auth.deviceFilter }),
        ports.alarmCheck.getCriticalAlarmCount(pid),
      ]);

      // Enforce device-scoped RBAC on all template parameter devices
      for (let i = 0; i < template.parameters.length; i++) {
        const live = ctx.allTagMap.get(template.parameters[i].tagName);
        if (live?.deviceId) {
          assertDeviceAccess(auth, live.deviceId);
        }
      }

      const plan = buildRollbackPlan(template, sourceExec, ctx.allTagMap);
      const blockers = [...plan.blockers];

      // Fail-closed safety interlocks prior to writing restore values
      if (template.blockOnCriticalAlarms) {
        if (!alarmCheck.available || !Number.isFinite(alarmCheck.count)) {
          blockers.push({
            code: 'ALARM_SUBSYSTEM_UNAVAILABLE',
            message: `Rollback blocked: alarm subsystem is unavailable (${alarmCheck.error || 'cannot verify critical alarms'}).`,
          });
        } else if (alarmCheck.count > 0) {
          blockers.push({
            code: 'CRITICAL_ALARM_ACTIVE',
            message: `Rollback blocked: ${alarmCheck.count} active CRITICAL alarm(s) present.`,
          });
        }
      }

      if (template.interlockTag) {
        const liveIl = ctx.allTagMap.get(template.interlockTag) || null;
        const ilQuality = String(liveIl?.quality || 'DISCONNECTED').toUpperCase();
        if (!liveIl || ilQuality !== 'GOOD') {
          blockers.push({
            code: 'INTERLOCK_TAG_BAD_QUALITY',
            tagName: template.interlockTag,
            message: `Interlock tag "${template.interlockTag}" quality is ${ilQuality} (must be GOOD for rollback).`,
          });
        } else if (!compareInterlock(liveIl.value, template.interlockOperator, template.interlockExpectedValue)) {
          blockers.push({
            code: 'INTERLOCK_CONDITION_FAILED',
            tagName: template.interlockTag,
            message: `Interlock condition failed: ${template.interlockTag} (${String(liveIl.value)}) does not satisfy "${template.interlockOperator} ${String(template.interlockExpectedValue)}".`,
          });
        }
      }

      // Check entitlements & redundancy fencing
      for (let i = 0; i < plan.steps.length; i++) {
        const ps = plan.steps[i];
        const live = ctx.allTagMap.get(ps.tagName);
        if (live?.isInternal !== true && ctx.entitlementsEnforced && !ports.entitlement.isTagEnabled(pid, ps.tagName)) {
          blockers.push({
            code: 'TAG_NOT_ENTITLED',
            tagName: ps.tagName,
            message: `Tag "${ps.tagName}" is disabled for Recipes by project entitlement.`,
          });
        }
        const fence = ports.redundancy.assertWriteAllowed(pid, live?.deviceId || null);
        if (fence && fence.ok === false) {
          throw createError(409, fence.error, {
            code: fence.code || 'REDUNDANCY_WRITE_FENCED',
            ownerNodeId: fence.ownerNodeId,
            ownerBaseUrl: fence.ownerBaseUrl,
          });
        }
      }

      if (blockers.length > 0) {
        const hasEntitlementBlocker = blockers.some((b) => b.code === 'TAG_NOT_ENTITLED');
        throw createError(
          hasEntitlementBlocker ? 403 : 409,
          `Rollback blocked: ${blockers.map((b) => `[${b.code}] ${b.message}`).join('; ')}`,
          {
            code: blockers[0]?.code || 'ROLLBACK_BLOCKED',
            blockers,
          }
        );
      }

      // Execute LIFO restore writes strictly sequentially
      const steps = [];
      let verifiedSteps = 0;
      let failedSteps = 0;
      let abortedOnError = false;

      for (let i = 0; i < plan.steps.length; i++) {
        const ps = plan.steps[i];
        if (abortedOnError) {
          failedSteps++;
          steps.push({
            id: randomId(),
            stepOrder: i,
            paramKey: ps.paramKey,
            tagName: ps.tagName,
            targetValue: ps.restoreValue,
            previousValue: ps.currentLiveValue,
            writtenValue: null,
            readbackValue: null,
            tolerance: ps.tolerance,
            status: 'SKIPPED',
            errorMessage: 'Skipped due to earlier rollback step failure.',
            executedAt: new Date().toISOString(),
          });
          continue;
        }

        try {
          const writeRes = await ports.tagGateway.writeTag({
            projectId: pid,
            mappingId: ps.mappingId,
            value: ps.restoreValue,
            actor,
            source: 'recipes-rollback',
          });

          if (writeRes && typeof writeRes === 'object' && writeRes.ok === false) {
            throw new Error(String(writeRes.error || writeRes.message || `Rollback write failed for "${ps.tagName}".`));
          }

          const isWriteOnly = String(ps.access || '').toLowerCase() === 'write';
          let readbackValue = null;
          let readbackQualityError = '';

          if (writeRes && typeof writeRes === 'object' && writeRes.actual !== undefined) {
            readbackValue = writeRes.actual;
          } else if (writeRes && typeof writeRes === 'object' && writeRes.readback !== undefined) {
            readbackValue = writeRes.readback;
          } else if (!isWriteOnly) {
            const freshSnap = await ports.tagGateway.getLiveSnapshot(pid);
            const freshTag = (Array.isArray(freshSnap?.tags) ? freshSnap.tags : []).find(
              (t) => t && t.tag === ps.tagName
            );
            const freshQuality = String(freshTag?.quality || 'DISCONNECTED').toUpperCase();
            if (!freshTag || freshQuality !== 'GOOD') {
              readbackQualityError = `Readback tag quality is not GOOD (${freshQuality}).`;
            } else {
              readbackValue = freshTag.value !== undefined ? freshTag.value : null;
            }
          }

          let stepStatus = 'VERIFIED';
          let errorMessage = '';

          if (writeRes && typeof writeRes === 'object' && writeRes.verified === false) {
            stepStatus = 'MISMATCH';
            errorMessage = String(writeRes.readbackError || 'Driver readback verification failed.');
            failedSteps++;
            if (template.stopOnError) abortedOnError = true;
          } else if (template.verifyReadback) {
            if (isWriteOnly && readbackValue === null && (!writeRes || writeRes.ok !== false)) {
              stepStatus = 'VERIFIED';
              errorMessage = 'Write-only tag: rollback write acknowledged.';
              verifiedSteps++;
            } else if (readbackQualityError) {
              stepStatus = 'MISMATCH';
              errorMessage = readbackQualityError;
              failedSteps++;
              if (template.stopOnError) abortedOnError = true;
            } else {
              const vr = verifyReadbackValue({
                targetValue: ps.restoreValue,
                actualValue: readbackValue,
                dataType: ps.dataType,
                tolerance: ps.tolerance,
              });
              if (!vr.verified) {
                stepStatus = 'MISMATCH';
                errorMessage = `Rollback readback mismatch for "${ps.tagName}": expected ${JSON.stringify(ps.restoreValue)}, read ${JSON.stringify(readbackValue)}.`;
                failedSteps++;
                if (template.stopOnError) abortedOnError = true;
              } else {
                verifiedSteps++;
              }
            }
          } else {
            verifiedSteps++;
          }

          steps.push({
            id: randomId(),
            stepOrder: i,
            paramKey: ps.paramKey,
            tagName: ps.tagName,
            targetValue: ps.restoreValue,
            previousValue: ps.currentLiveValue,
            writtenValue: ps.restoreValue,
            readbackValue,
            tolerance: ps.tolerance,
            status: stepStatus,
            errorMessage,
            executedAt: new Date().toISOString(),
          });
        } catch (err) {
          failedSteps++;
          if (template.stopOnError) abortedOnError = true;
          steps.push({
            id: randomId(),
            stepOrder: i,
            paramKey: ps.paramKey,
            tagName: ps.tagName,
            targetValue: ps.restoreValue,
            previousValue: ps.currentLiveValue,
            writtenValue: null,
            readbackValue: null,
            tolerance: ps.tolerance,
            status: 'FAILED',
            errorMessage: String(err?.message || err || 'Rollback tag write failed.'),
            executedAt: new Date().toISOString(),
          });
        }
      }

      const totalSteps = plan.steps.length;
      const finalStatus =
        failedSteps === 0 && verifiedSteps === totalSteps
          ? 'VERIFIED'
          : verifiedSteps > 0
            ? 'PARTIAL'
            : 'FAILED';

      const finishedMs = Date.now();
      const finishedAt = new Date(finishedMs).toISOString();

      const execution = repository.recordExecution(
        {
          id: randomId(),
          projectId: pid,
          templateId: template.id,
          templateName: template.name,
          recipeId: sourceExec.recipeId,
          recipeName: sourceExec.recipeName,
          recipeVersion: sourceExec.recipeVersion,
          direction: 'ROLLBACK',
          batchCode: sourceExec.batchCode || '',
          status: finalStatus,
          actor,
          role,
          totalSteps,
          verifiedSteps,
          failedSteps,
          blockedReason: '',
          interlockSnapshot: {
            sourceExecutionId: sourceExec.id,
            criticalAlarmCount: alarmCheck.available ? alarmCheck.count : null,
            alarmCheck,
          },
          startedAt,
          finishedAt,
          durationMs: Math.max(0, finishedMs - startedMs),
        },
        steps,
        { markActive: false }
      );

      ports.audit.emit(pid, {
        category: 'WRITE',
        action: 'RECIPE_ROLLBACK',
        severity: finalStatus === 'VERIFIED' ? 'WARN' : 'ERROR',
        actor,
        target: sourceExec.recipeName,
        detail: `Rolled back execution ${sourceExec.id} for "${sourceExec.recipeName}" v${sourceExec.recipeVersion}: ${finalStatus} (${verifiedSteps}/${totalSteps} restored)`,
        metadata: {
          executionId: execution.id,
          sourceExecutionId: sourceExec.id,
          templateId: template.id,
          recipeId: sourceExec.recipeId,
          status: finalStatus,
          verifiedSteps,
          failedSteps,
          totalSteps,
        },
      });

      return {
        ok: true,
        execution,
        sourceExecutionId: sourceExec.id,
      };
    } finally {
      releaseLock();
    }
  }

  return { rollbackExecution };
}
