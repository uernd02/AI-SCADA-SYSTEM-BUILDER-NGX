// Application service layer for Display Profile orchestration and IEC 62443 RBAC.
// Coordinates domain validation, repository persistence, and optional audit callbacks.

import { DEFAULT_DISPLAY_PROFILE } from '../domain/screenPresets.js';
import {
  createDomainError,
  validateDisplayProfileInput,
  validateProjectId,
} from '../domain/validators.js';

// Fail-closed engineering write allowlist (IEC 62443 RBAC):
// Operators, viewers, readonly, guest, and unknown/empty roles are read-only for engineering screen configuration.
const WRITE_ALLOWED_ROLES = new Set([
  'admin',
  'administrator',
  'engineer',
  'publisher',
]);

// Explicitly tracked readonly roles for clear diagnostic messaging.
const READONLY_ROLES = new Set(['viewer', 'readonly', 'read-only', 'guest', 'anonymous']);

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

function stripRecordMeta(record) {
  return {
    presetId: record.presetId,
    width: record.width,
    height: record.height,
    aspectRatio: record.aspectRatio,
    fitMode: record.fitMode,
    inputProfile: record.inputProfile,
    minReadableFontPx: record.minReadableFontPx,
    autoCollapseSidebarBelowPx: record.autoCollapseSidebarBelowPx,
    showSafeFrame: Boolean(record.showSafeFrame),
  };
}

function assertWriteAuthorized(ctx) {
  const role = normalizeRole(ctx?.role);
  if (!role || READONLY_ROLES.has(role) || !WRITE_ALLOWED_ROLES.has(role)) {
    throw createDomainError(
      403,
      `Role '${role || 'none'}' is not authorized to modify display profiles.`,
      'FORBIDDEN'
    );
  }
  const actor = String(ctx?.actor || '').trim().slice(0, 128) || role;
  return { role, actor };
}

function requireValidProjectId(projectId) {
  const valid = validateProjectId(projectId);
  if (!valid) {
    throw createDomainError(400, 'Invalid or missing projectId.', 'INVALID_PROJECT_ID');
  }
  return valid;
}

/**
 * Create the Display Profile service wrapping the repository and optional audit sink.
 */
export function createDisplayProfileService({ repository, onAudit } = {}) {
  if (!repository) {
    throw new TypeError('createDisplayProfileService requires a repository instance.');
  }

  function emitAudit(event) {
    if (typeof onAudit !== 'function') return;
    try {
      onAudit(event);
    } catch {
      // Audit sink outages must never corrupt or roll back an already-committed profile save.
    }
  }

  return {
    /**
     * Retrieve a project's display profile, falling back cleanly to DEFAULT_DISPLAY_PROFILE
     * when the project has not been explicitly configured yet.
     */
    getProfile(projectId) {
      const id = requireValidProjectId(projectId);
      const saved = repository.getProfile(id);
      if (!saved) {
        return {
          projectId: id,
          configured: false,
          profile: { ...DEFAULT_DISPLAY_PROFILE },
          updatedBy: null,
          updatedAt: null,
        };
      }
      return {
        projectId: id,
        configured: true,
        profile: stripRecordMeta(saved),
        updatedBy: saved.updatedBy,
        updatedAt: saved.updatedAt,
      };
    },

    /**
     * Validate, authorize (IEC 62443 RBAC), persist, and audit a project display profile update.
     */
    saveProfile(projectId, input, ctx = {}) {
      const { role, actor } = assertWriteAuthorized(ctx);
      const id = requireValidProjectId(projectId);

      const validation = validateDisplayProfileInput(input);
      if (!validation.ok) {
        const err = createDomainError(
          400,
          validation.errors.join(' '),
          'VALIDATION_ERROR'
        );
        err.errors = validation.errors;
        throw err;
      }

      const saved = repository.upsertProfile(id, validation.profile, actor);
      const profile = stripRecordMeta(saved);

      emitAudit({
        module: 'display-profile',
        action: 'profile.updated',
        projectId: id,
        actor,
        role,
        presetId: profile.presetId,
        width: profile.width,
        height: profile.height,
        fitMode: profile.fitMode,
        inputProfile: profile.inputProfile,
        at: saved.updatedAt,
      });

      return {
        projectId: id,
        configured: true,
        profile,
        updatedBy: saved.updatedBy,
        updatedAt: saved.updatedAt,
      };
    },

    /**
     * Return a clean, portable JSON representation suitable for embedding in project.json exports.
     */
    getExportProfile(projectId) {
      const result = this.getProfile(projectId);
      return {
        schemaVersion: 1,
        configured: result.configured,
        profile: { ...result.profile },
      };
    },
  };
}
