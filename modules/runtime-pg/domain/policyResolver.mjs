/**
 * Deterministic Historian Storage Policy Resolver.
 *
 * Strictly evaluates precedence:
 *   tag > device > asset_node (deepest leaf equipment up to root site) > project
 *
 * Pure JS — zero external dependencies.
 */

function lookupPolicy(policiesById, policyId) {
  if (!policiesById || !policyId) {
    return null;
  }
  if (policiesById instanceof Map) {
    return policiesById.get(policyId) ?? null;
  }
  return Object.prototype.hasOwnProperty.call(policiesById, policyId)
    ? (policiesById[policyId] ?? null)
    : null;
}

function isAssignmentActive(assignment) {
  if (!assignment || typeof assignment !== 'object') {
    return false;
  }
  if (assignment.is_active === false || assignment.enabled === false) {
    return false;
  }
  return Boolean(assignment.target_type && assignment.target_id && assignment.policy_id);
}

/**
 * Resolves the effective historian storage policy for a tag using deterministic hierarchy precedence:
 * `tag` > `device` > `asset_node` (ordered leaf-to-root) > `project`.
 *
 * @param {object} params
 * @param {string | null | undefined} [params.tagId]
 * @param {string | null | undefined} [params.deviceId]
 * @param {string[]} [params.assetNodeIds=[]] Ordered from deepest leaf equipment up to root site.
 * @param {string | null | undefined} [params.projectId]
 * @param {Map<string, object> | Record<string, object>} params.policiesById
 * @param {Array<{ target_type: string, target_id: string, policy_id: string, is_active?: boolean, enabled?: boolean }>} params.assignments
 * @returns {{ policy: object, matchedLevel: 'tag' | 'device' | 'asset_node' | 'project', matchedTargetId: string } | null}
 */
export function resolveEffectiveHistorianPolicy({
  tagId,
  deviceId,
  assetNodeIds = [],
  projectId,
  policiesById,
  assignments,
} = {}) {
  if (!Array.isArray(assignments) || assignments.length === 0 || !policiesById) {
    return null;
  }

  // Index first valid active assignment per (target_type, target_id)
  const index = new Map();
  for (const assignment of assignments) {
    if (!isAssignmentActive(assignment)) {
      continue;
    }
    const policy = lookupPolicy(policiesById, assignment.policy_id);
    if (!policy) {
      continue;
    }
    const key = `${assignment.target_type}:${assignment.target_id}`;
    if (!index.has(key)) {
      index.set(key, { policy, targetId: assignment.target_id });
    }
  }

  // 1. Tag level (highest precedence)
  if (tagId) {
    const hit = index.get(`tag:${tagId}`);
    if (hit) {
      return {
        policy: hit.policy,
        matchedLevel: 'tag',
        matchedTargetId: hit.targetId,
      };
    }
  }

  // 2. Device level
  if (deviceId) {
    const hit = index.get(`device:${deviceId}`);
    if (hit) {
      return {
        policy: hit.policy,
        matchedLevel: 'device',
        matchedTargetId: hit.targetId,
      };
    }
  }

  // 3. Asset node hierarchy (deepest leaf equipment -> root site)
  if (Array.isArray(assetNodeIds)) {
    for (const nodeId of assetNodeIds) {
      if (!nodeId) {
        continue;
      }
      const hit = index.get(`asset_node:${nodeId}`);
      if (hit) {
        return {
          policy: hit.policy,
          matchedLevel: 'asset_node',
          matchedTargetId: hit.targetId,
        };
      }
    }
  }

  // 4. Project level (lowest precedence fallback)
  if (projectId) {
    const hit = index.get(`project:${projectId}`);
    if (hit) {
      return {
        policy: hit.policy,
        matchedLevel: 'project',
        matchedTargetId: hit.targetId,
      };
    }
  }

  return null;
}
