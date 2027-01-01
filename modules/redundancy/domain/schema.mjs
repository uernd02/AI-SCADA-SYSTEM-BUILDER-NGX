// Pure Domain Schema, Validation, Normalization, Secret Stripping & Canonical Config Hashing
// ZERO I/O, ZERO external dependencies (node:crypto ONLY).

import crypto from 'node:crypto';
import { isBlockedSsrfHostname } from './security.mjs';

export const REDUNDANCY_MODES = Object.freeze([
  'standalone',
  'hot-standby',
  'warm-standby',
  'active-active',
]);

export const FAILBACK_POLICIES = Object.freeze([
  'manual',
  'delayed-auto',
]);

export const WITNESS_MODES = Object.freeze([
  'none',
  'http-witness',
  'gateway-tcp',
  'pg-lease',
]);

export const DB_TOPOLOGIES = Object.freeze([
  'local-sqlite-replicated',
  'shared-postgres',
  'edge-sqlite-cloud-sync',
]);

export const CLOUD_SYNC_PROVIDERS = Object.freeze([
  'none',
  'http-api',
  'postgres',
]);

export const POLLING_POLICIES = Object.freeze([
  'active-only',
  'standby-passive',
]);

export const NODE_STATES = Object.freeze([
  'STANDALONE',
  'SYNCING',
  'STANDBY_READY',
  'ACTIVE_LEADER',
  'FENCED',
]);

export const CLUSTER_HEALTH_MODES = Object.freeze([
  'STANDALONE',
  'REDUNDANT_HEALTHY',
  'DEGRADED_SIMPLEX',
  'SYNCING',
  'SPLIT_BRAIN_FENCED',
]);

const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CLUSTER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const ENV_VAR_RE = /^[A-Z_][A-Z0-9_]{0,63}$/i;
const HOST_RE = /^[a-z0-9][a-z0-9.:_-]{0,253}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_EXACT_KEYS = new Set([
  'clustersecret',
  'witnesssecret',
  'secret',
  'sharedsecret',
  'token',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'bearertoken',
  'password',
  'passwd',
  'apikey',
  'privatekey',
  'hmackey',
  'authorization',
  'authheader',
]);
// Non-secret environment variable reference names preserved by stripSecretsForExport() (IEC 62443: never store secret values)
const SAFE_ENV_REF_KEYS = new Set(['secretenvvar', 'tokenenvvar', 'databaseurlenvvar']);

export function generateClusterId() {
  return `cluster-${crypto.randomBytes(8).toString('hex')}`;
}

export function generateClusterSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

export function defaultRedundancyConfig() {
  return {
    enabled: false,
    mode: 'standalone',
    clusterId: 'cluster-default',
    heartbeatIntervalMs: 1000,
    failoverTimeoutMs: 4000,
    failbackPolicy: 'manual',
    failbackHoldDownMs: 60000,
    clockDriftWarnMs: 1000,
    pollingPolicy: 'active-only',
    dbTopology: 'local-sqlite-replicated',
    secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
    nodes: [],
    witness: {
      mode: 'none',
      url: '',
      host: '',
      port: 0,
      timeoutMs: 1500,
      secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
    },
    health: {
      minHealthyScore: 60,
      degradedScore: 80,
      maxDiskUsedRatio: 0.95,
      maxEventLoopLagMs: 500,
    },
    sharding: {
      deviceAssignments: {},
    },
    storeAndForward: {
      enabled: true,
      maxBufferBytes: 50 * 1024 * 1024,
      maxItems: 50000,
      backfillBatchSize: 200,
      backfillIntervalMs: 1000,
    },
    clientLoadBalancing: {
      routeReadOnlyToStandby: false,
    },
    security: {
      replayWindowMs: 30000,
      secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
    },
    cloudSync: {
      enabled: false,
      provider: 'none', // 'none' | 'http-api' | 'postgres'
      targetUrl: '', // Non-secret HTTPS API endpoint when provider === 'http-api' (NEVER credentials!)
      tokenEnvVar: 'REDUNDANCY_CLOUD_SYNC_TOKEN',
      databaseUrlEnvVar: 'REDUNDANCY_CLOUD_DATABASE_URL',
      flushIntervalMs: 5000, // 1000..300000
      batchSize: 200, // 10..2000
      allowInsecureHttp: false,
    },
  };
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function collectForbiddenKeys(value, pathPrefix, errors) {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectForbiddenKeys(value[i], `${pathPrefix}[${i}]`, errors);
    }
    return;
  }
  const ownKeys = Object.getOwnPropertyNames(value);
  for (const key of ownKeys) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(`Forbidden key "${key}" detected at ${pathPrefix || 'root'}`);
      continue;
    }
    collectForbiddenKeys(value[key], pathPrefix ? `${pathPrefix}.${key}` : key, errors);
  }
}

function validateHttpUrl(rawUrl, fieldLabel, errors) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    errors.push(`${fieldLabel} must be a non-empty http/https URL`);
    return '';
  }
  const trimmed = rawUrl.trim();
  if (/^https?:\/\/[^/]*@/.test(trimmed)) {
    errors.push(`${fieldLabel} must not contain embedded credentials`);
    return '';
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    errors.push(`${fieldLabel} is not a valid URL`);
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    errors.push(`${fieldLabel} must use http: or https: protocol`);
    return '';
  }
  if (parsed.username || parsed.password) {
    errors.push(`${fieldLabel} must not contain embedded credentials`);
    return '';
  }
  if (isBlockedSsrfHostname(parsed.hostname)) {
    errors.push(`${fieldLabel} cannot target a link-local, unspecified, or cloud metadata host`);
    return '';
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function isLoopbackHostname(rawHostname) {
  let host = String(rawHostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function validateIntRange(value, fallback, min, max, label, errors) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    errors.push(`${label} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return value;
}

function validateNumberRange(value, fallback, min, max, label, errors) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    errors.push(`${label} must be a finite number between ${min} and ${max}`);
    return fallback;
  }
  return value;
}

function validateEnvVarName(value, fallback, label, errors) {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' || !ENV_VAR_RE.test(value.trim())) {
    errors.push(`${label} must be a valid environment variable name`);
    return fallback;
  }
  return value.trim();
}

export function validateRedundancyConfig(raw) {
  const errors = [];
  if (raw === undefined || raw === null) {
    return { ok: true, config: defaultRedundancyConfig() };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Redundancy config must be a plain object'] };
  }

  collectForbiddenKeys(raw, '', errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const defaults = defaultRedundancyConfig();

  const enabled = raw.enabled === undefined ? defaults.enabled : raw.enabled;
  if (typeof enabled !== 'boolean') {
    errors.push('enabled must be a boolean');
  }

  const mode = raw.mode === undefined ? (enabled ? 'hot-standby' : 'standalone') : raw.mode;
  if (typeof mode !== 'string' || !REDUNDANCY_MODES.includes(mode)) {
    errors.push(`mode must be one of: ${REDUNDANCY_MODES.join(', ')}`);
  } else if (enabled === true && mode === 'standalone') {
    errors.push('mode cannot be "standalone" when redundancy is enabled');
  }

  let clusterId = raw.clusterId;
  if (clusterId === undefined || (typeof clusterId === 'string' && clusterId.trim() === '')) {
    clusterId = generateClusterId();
  } else if (typeof clusterId !== 'string' || !CLUSTER_ID_RE.test(clusterId.trim())) {
    errors.push('clusterId must be a non-empty slug/UUID (alphanumeric, ".", "_", "-")');
    clusterId = defaults.clusterId;
  } else {
    clusterId = clusterId.trim();
  }

  const heartbeatIntervalMs = validateIntRange(
    raw.heartbeatIntervalMs,
    defaults.heartbeatIntervalMs,
    200,
    10000,
    'heartbeatIntervalMs',
    errors
  );

  const defaultFailover = Math.max(defaults.failoverTimeoutMs, heartbeatIntervalMs * 4);
  const failoverTimeoutMs = validateIntRange(
    raw.failoverTimeoutMs,
    Math.min(60000, defaultFailover),
    1000,
    60000,
    'failoverTimeoutMs',
    errors
  );
  if (failoverTimeoutMs < 3 * heartbeatIntervalMs) {
    errors.push(`failoverTimeoutMs (${failoverTimeoutMs}) must be >= 3 * heartbeatIntervalMs (${3 * heartbeatIntervalMs})`);
  }

  const failbackPolicy = raw.failbackPolicy === undefined ? defaults.failbackPolicy : raw.failbackPolicy;
  if (typeof failbackPolicy !== 'string' || !FAILBACK_POLICIES.includes(failbackPolicy)) {
    errors.push(`failbackPolicy must be one of: ${FAILBACK_POLICIES.join(', ')}`);
  }

  const failbackHoldDownMs = validateIntRange(
    raw.failbackHoldDownMs,
    defaults.failbackHoldDownMs,
    5000,
    3600000,
    'failbackHoldDownMs',
    errors
  );

  const clockDriftWarnMs = validateIntRange(
    raw.clockDriftWarnMs,
    defaults.clockDriftWarnMs,
    100,
    60000,
    'clockDriftWarnMs',
    errors
  );

  const pollingPolicy = raw.pollingPolicy === undefined ? defaults.pollingPolicy : raw.pollingPolicy;
  if (typeof pollingPolicy !== 'string' || !POLLING_POLICIES.includes(pollingPolicy)) {
    errors.push(`pollingPolicy must be one of: ${POLLING_POLICIES.join(', ')}`);
  }

  const dbTopology = raw.dbTopology === undefined ? defaults.dbTopology : raw.dbTopology;
  if (typeof dbTopology !== 'string' || !DB_TOPOLOGIES.includes(dbTopology)) {
    errors.push(`dbTopology must be one of: ${DB_TOPOLOGIES.join(', ')}`);
  }

  // Nodes validation (N >= 2 when enabled)
  const rawNodes = raw.nodes === undefined ? [] : raw.nodes;
  const normalizedNodes = [];
  const seenNodeIds = new Set();
  const seenBaseUrls = new Set();

  if (!Array.isArray(rawNodes)) {
    errors.push('nodes must be an array');
  } else {
    if (enabled === true && rawNodes.length < 2) {
      errors.push('At least 2 nodes are required when redundancy is enabled');
    }
    for (let i = 0; i < rawNodes.length; i += 1) {
      const node = rawNodes[i];
      const prefix = `nodes[${i}]`;
      if (!isPlainObject(node)) {
        errors.push(`${prefix} must be a plain object`);
        continue;
      }
      const id = typeof node.id === 'string' ? node.id.trim() : '';
      if (!id || !NODE_ID_RE.test(id)) {
        errors.push(`${prefix}.id must match /^[a-z0-9][a-z0-9_-]{0,63}$/i`);
      } else if (seenNodeIds.has(id)) {
        errors.push(`Duplicate node id "${id}" in nodes`);
      } else {
        seenNodeIds.add(id);
      }

      let name = node.name === undefined ? id : node.name;
      if (typeof name !== 'string' || !name.trim()) {
        errors.push(`${prefix}.name must be a non-empty string`);
        name = id;
      } else {
        name = name.trim();
      }

      const defaultPriority = Math.min(1000, (i + 1) * 10);
      const priority = validateIntRange(node.priority, defaultPriority, 1, 1000, `${prefix}.priority`, errors);

      const baseUrl = validateHttpUrl(node.baseUrl, `${prefix}.baseUrl`, errors);
      if (baseUrl) {
        if (seenBaseUrls.has(baseUrl)) {
          errors.push(`Duplicate node baseUrl "${baseUrl}" in nodes`);
        } else {
          seenBaseUrls.add(baseUrl);
        }
      }

      let syncUrl = '';
      if (node.syncUrl !== undefined && node.syncUrl !== null && node.syncUrl !== '') {
        syncUrl = validateHttpUrl(node.syncUrl, `${prefix}.syncUrl`, errors);
      }

      let group = '';
      if (node.group !== undefined && node.group !== null) {
        if (typeof node.group !== 'string') {
          errors.push(`${prefix}.group must be a string`);
        } else {
          group = node.group.trim();
        }
      }

      normalizedNodes.push({
        id,
        name,
        priority,
        baseUrl,
        ...(syncUrl ? { syncUrl } : {}),
        ...(group ? { group } : {}),
      });
    }
  }

  // Witness validation
  const rawWitness = raw.witness === undefined ? {} : raw.witness;
  const normalizedWitness = { ...defaults.witness };
  if (!isPlainObject(rawWitness)) {
    errors.push('witness must be a plain object');
  } else {
    const wMode = rawWitness.mode === undefined ? defaults.witness.mode : rawWitness.mode;
    if (typeof wMode !== 'string' || !WITNESS_MODES.includes(wMode)) {
      errors.push(`witness.mode must be one of: ${WITNESS_MODES.join(', ')}`);
    } else {
      normalizedWitness.mode = wMode;
    }

    normalizedWitness.timeoutMs = validateIntRange(
      rawWitness.timeoutMs,
      defaults.witness.timeoutMs,
      200,
      10000,
      'witness.timeoutMs',
      errors
    );
    normalizedWitness.secretEnvVar = validateEnvVarName(
      rawWitness.secretEnvVar,
      defaults.witness.secretEnvVar,
      'witness.secretEnvVar',
      errors
    );

    if (normalizedWitness.mode === 'http-witness') {
      normalizedWitness.url = validateHttpUrl(rawWitness.url, 'witness.url', errors);
    } else if (rawWitness.url !== undefined && rawWitness.url !== '') {
      normalizedWitness.url = validateHttpUrl(rawWitness.url, 'witness.url', errors);
    }

    if (normalizedWitness.mode === 'gateway-tcp') {
      const host = typeof rawWitness.host === 'string' ? rawWitness.host.trim() : '';
      if (!host || !HOST_RE.test(host) || isBlockedSsrfHostname(host)) {
        errors.push('witness.host must be a valid non-link-local hostname or IP address for gateway-tcp mode');
      } else {
        normalizedWitness.host = host;
      }
      normalizedWitness.port = validateIntRange(
        rawWitness.port,
        -1,
        1,
        65535,
        'witness.port',
        errors
      );
    } else {
      if (rawWitness.host !== undefined && rawWitness.host !== '') {
        if (typeof rawWitness.host !== 'string' || !HOST_RE.test(rawWitness.host.trim())) {
          errors.push('witness.host must be a valid hostname or IP address');
        } else {
          normalizedWitness.host = rawWitness.host.trim();
        }
      }
      if (rawWitness.port !== undefined && rawWitness.port !== 0) {
        normalizedWitness.port = validateIntRange(rawWitness.port, 0, 1, 65535, 'witness.port', errors);
      }
    }
  }

  // Health policy validation
  const rawHealth = raw.health === undefined ? {} : raw.health;
  const normalizedHealth = { ...defaults.health };
  if (!isPlainObject(rawHealth)) {
    errors.push('health must be a plain object');
  } else {
    normalizedHealth.minHealthyScore = validateNumberRange(
      rawHealth.minHealthyScore,
      defaults.health.minHealthyScore,
      10,
      95,
      'health.minHealthyScore',
      errors
    );
    normalizedHealth.degradedScore = validateNumberRange(
      rawHealth.degradedScore,
      defaults.health.degradedScore,
      20,
      99,
      'health.degradedScore',
      errors
    );
    if (normalizedHealth.degradedScore < normalizedHealth.minHealthyScore) {
      errors.push('health.degradedScore must be >= health.minHealthyScore');
    }
    normalizedHealth.maxDiskUsedRatio = validateNumberRange(
      rawHealth.maxDiskUsedRatio,
      defaults.health.maxDiskUsedRatio,
      0.5,
      0.99,
      'health.maxDiskUsedRatio',
      errors
    );
    normalizedHealth.maxEventLoopLagMs = validateNumberRange(
      rawHealth.maxEventLoopLagMs,
      defaults.health.maxEventLoopLagMs,
      50,
      10000,
      'health.maxEventLoopLagMs',
      errors
    );
  }

  // Sharding validation
  const rawSharding = raw.sharding === undefined ? {} : raw.sharding;
  const normalizedAssignments = {};
  if (!isPlainObject(rawSharding)) {
    errors.push('sharding must be a plain object');
  } else if (rawSharding.deviceAssignments !== undefined) {
    if (!isPlainObject(rawSharding.deviceAssignments)) {
      errors.push('sharding.deviceAssignments must be a plain object');
    } else {
      for (const deviceId of Object.keys(rawSharding.deviceAssignments)) {
        if (!deviceId.trim()) {
          errors.push('sharding.deviceAssignments cannot contain empty device IDs');
          continue;
        }
        const entry = rawSharding.deviceAssignments[deviceId];
        if (!isPlainObject(entry)) {
          errors.push(`sharding.deviceAssignments["${deviceId}"] must be a plain object`);
          continue;
        }
        const preferredNodeId = typeof entry.preferredNodeId === 'string' ? entry.preferredNodeId.trim() : '';
        if (!preferredNodeId) {
          errors.push(`sharding.deviceAssignments["${deviceId}"].preferredNodeId must be a non-empty string`);
        } else if (enabled === true && !seenNodeIds.has(preferredNodeId)) {
          errors.push(`sharding.deviceAssignments["${deviceId}"].preferredNodeId "${preferredNodeId}" does not exist in nodes`);
        }

        let failoverOrder;
        if (entry.failoverOrder !== undefined) {
          if (!Array.isArray(entry.failoverOrder)) {
            errors.push(`sharding.deviceAssignments["${deviceId}"].failoverOrder must be an array`);
          } else {
            const seenOrder = new Set();
            failoverOrder = [];
            for (const nid of entry.failoverOrder) {
              if (typeof nid !== 'string' || !nid.trim()) {
                errors.push(`sharding.deviceAssignments["${deviceId}"].failoverOrder must contain non-empty node IDs`);
                continue;
              }
              const trimmedNid = nid.trim();
              if (seenOrder.has(trimmedNid)) {
                errors.push(`Duplicate node id "${trimmedNid}" in failoverOrder for "${deviceId}"`);
                continue;
              }
              seenOrder.add(trimmedNid);
              if (enabled === true && !seenNodeIds.has(trimmedNid)) {
                errors.push(`sharding.deviceAssignments["${deviceId}"].failoverOrder references unknown node "${trimmedNid}"`);
              }
              failoverOrder.push(trimmedNid);
            }
          }
        }

        normalizedAssignments[deviceId] = {
          preferredNodeId,
          ...(failoverOrder ? { failoverOrder } : {}),
        };
      }
    }
  }

  // Store-and-Forward validation
  const rawSf = raw.storeAndForward === undefined ? {} : raw.storeAndForward;
  const normalizedSf = { ...defaults.storeAndForward };
  if (!isPlainObject(rawSf)) {
    errors.push('storeAndForward must be a plain object');
  } else {
    if (rawSf.enabled !== undefined) {
      if (typeof rawSf.enabled !== 'boolean') {
        errors.push('storeAndForward.enabled must be a boolean');
      } else {
        normalizedSf.enabled = rawSf.enabled;
      }
    }
    normalizedSf.maxBufferBytes = validateIntRange(
      rawSf.maxBufferBytes,
      defaults.storeAndForward.maxBufferBytes,
      1024 * 1024,
      2 * 1024 * 1024 * 1024,
      'storeAndForward.maxBufferBytes',
      errors
    );
    normalizedSf.maxItems = validateIntRange(
      rawSf.maxItems,
      defaults.storeAndForward.maxItems,
      100,
      500000,
      'storeAndForward.maxItems',
      errors
    );
    normalizedSf.backfillBatchSize = validateIntRange(
      rawSf.backfillBatchSize,
      defaults.storeAndForward.backfillBatchSize,
      10,
      2000,
      'storeAndForward.backfillBatchSize',
      errors
    );
    normalizedSf.backfillIntervalMs = validateIntRange(
      rawSf.backfillIntervalMs,
      defaults.storeAndForward.backfillIntervalMs,
      200,
      60000,
      'storeAndForward.backfillIntervalMs',
      errors
    );
  }

  // Client Load Balancing validation
  const rawLb = raw.clientLoadBalancing === undefined ? {} : raw.clientLoadBalancing;
  const normalizedLb = { ...defaults.clientLoadBalancing };
  if (!isPlainObject(rawLb)) {
    errors.push('clientLoadBalancing must be a plain object');
  } else if (rawLb.routeReadOnlyToStandby !== undefined) {
    if (typeof rawLb.routeReadOnlyToStandby !== 'boolean') {
      errors.push('clientLoadBalancing.routeReadOnlyToStandby must be a boolean');
    } else {
      normalizedLb.routeReadOnlyToStandby = rawLb.routeReadOnlyToStandby;
    }
  }

  // Security validation
  const rawSec = raw.security === undefined ? {} : raw.security;
  const normalizedSec = { ...defaults.security };
  let topSecretEnvVar = raw.secretEnvVar;
  if (!isPlainObject(rawSec)) {
    errors.push('security must be a plain object');
  } else {
    normalizedSec.replayWindowMs = validateIntRange(
      rawSec.replayWindowMs,
      defaults.security.replayWindowMs,
      5000,
      120000,
      'security.replayWindowMs',
      errors
    );
    const chosenEnvVar = rawSec.secretEnvVar !== undefined ? rawSec.secretEnvVar : topSecretEnvVar;
    normalizedSec.secretEnvVar = validateEnvVarName(
      chosenEnvVar,
      defaults.security.secretEnvVar,
      'security.secretEnvVar',
      errors
    );
    topSecretEnvVar = normalizedSec.secretEnvVar;
  }

  // Cloud Sync validation (IEC 62443: TLS required for external HTTP API endpoints unless explicitly opted in;
  // secrets are referenced ONLY via environment variable names, NEVER stored in config).
  const rawCloudSync = raw.cloudSync === undefined ? {} : raw.cloudSync;
  const normalizedCloudSync = { ...defaults.cloudSync };
  if (!isPlainObject(rawCloudSync)) {
    errors.push('cloudSync must be a plain object');
  } else {
    if (rawCloudSync.enabled !== undefined) {
      if (typeof rawCloudSync.enabled !== 'boolean') {
        errors.push('cloudSync.enabled must be a boolean');
      } else {
        normalizedCloudSync.enabled = rawCloudSync.enabled;
      }
    }

    const csProvider = rawCloudSync.provider === undefined ? defaults.cloudSync.provider : rawCloudSync.provider;
    if (typeof csProvider !== 'string' || !CLOUD_SYNC_PROVIDERS.includes(csProvider)) {
      errors.push(`cloudSync.provider must be one of: ${CLOUD_SYNC_PROVIDERS.join(', ')}`);
    } else {
      normalizedCloudSync.provider = csProvider;
    }

    if (rawCloudSync.allowInsecureHttp !== undefined) {
      if (typeof rawCloudSync.allowInsecureHttp !== 'boolean') {
        errors.push('cloudSync.allowInsecureHttp must be a boolean');
      } else {
        normalizedCloudSync.allowInsecureHttp = rawCloudSync.allowInsecureHttp;
      }
    }

    normalizedCloudSync.tokenEnvVar = validateEnvVarName(
      rawCloudSync.tokenEnvVar,
      defaults.cloudSync.tokenEnvVar,
      'cloudSync.tokenEnvVar',
      errors
    );
    normalizedCloudSync.databaseUrlEnvVar = validateEnvVarName(
      rawCloudSync.databaseUrlEnvVar,
      defaults.cloudSync.databaseUrlEnvVar,
      'cloudSync.databaseUrlEnvVar',
      errors
    );
    normalizedCloudSync.flushIntervalMs = validateIntRange(
      rawCloudSync.flushIntervalMs,
      defaults.cloudSync.flushIntervalMs,
      1000,
      300000,
      'cloudSync.flushIntervalMs',
      errors
    );
    normalizedCloudSync.batchSize = validateIntRange(
      rawCloudSync.batchSize,
      defaults.cloudSync.batchSize,
      10,
      2000,
      'cloudSync.batchSize',
      errors
    );

    if (normalizedCloudSync.enabled === true && normalizedCloudSync.provider === 'http-api') {
      const cleanTargetUrl = validateHttpUrl(rawCloudSync.targetUrl, 'cloudSync.targetUrl', errors);
      if (cleanTargetUrl) {
        const parsedTarget = new URL(cleanTargetUrl);
        if (
          parsedTarget.protocol !== 'https:' &&
          normalizedCloudSync.allowInsecureHttp !== true &&
          !isLoopbackHostname(parsedTarget.hostname)
        ) {
          errors.push('cloudSync.targetUrl must use https: unless targeting loopback or cloudSync.allowInsecureHttp is true');
        } else {
          normalizedCloudSync.targetUrl = cleanTargetUrl;
        }
      }
    } else if (rawCloudSync.targetUrl !== undefined && rawCloudSync.targetUrl !== null && rawCloudSync.targetUrl !== '') {
      normalizedCloudSync.targetUrl = validateHttpUrl(rawCloudSync.targetUrl, 'cloudSync.targetUrl', errors);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const config = stripSecretsForExport({
    enabled,
    mode,
    clusterId,
    heartbeatIntervalMs,
    failoverTimeoutMs,
    failbackPolicy,
    failbackHoldDownMs,
    clockDriftWarnMs,
    pollingPolicy,
    dbTopology,
    secretEnvVar: topSecretEnvVar || defaults.secretEnvVar,
    nodes: normalizedNodes,
    witness: normalizedWitness,
    health: normalizedHealth,
    sharding: {
      deviceAssignments: normalizedAssignments,
    },
    storeAndForward: normalizedSf,
    clientLoadBalancing: normalizedLb,
    security: normalizedSec,
    cloudSync: normalizedCloudSync,
  });

  return { ok: true, config };
}

export function normalizeRedundancyConfig(raw) {
  const result = validateRedundancyConfig(raw);
  if (!result.ok) {
    throw new Error(`Invalid redundancy config: ${result.errors.join('; ')}`);
  }
  return result.config;
}

function isSecretKey(key) {
  const lower = String(key).toLowerCase();
  if (SAFE_ENV_REF_KEYS.has(lower)) return false;
  if (SECRET_EXACT_KEYS.has(lower)) return true;
  if (lower.endsWith('secret') || lower.endsWith('password') || lower.endsWith('token')) {
    return true;
  }
  return false;
}

function cloneWithoutSecrets(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => cloneWithoutSecrets(item));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || isSecretKey(key)) continue;
    out[key] = cloneWithoutSecrets(value[key]);
  }
  return out;
}

export function stripSecretsForExport(config) {
  if (!config || typeof config !== 'object') return config;
  return cloneWithoutSecrets(config);
}

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    sorted[key] = canonicalize(value[key]);
  }
  return sorted;
}

function isDefaultCloudSync(cs) {
  if (!isPlainObject(cs)) return false;
  const def = defaultRedundancyConfig().cloudSync;
  const defKeys = Object.keys(def);
  if (Object.keys(cs).length !== defKeys.length) return false;
  return defKeys.every((k) => cs[k] === def[k]);
}

export function computeConfigHash(config) {
  const clean = stripSecretsForExport(config || {});
  if (Array.isArray(clean.nodes)) {
    clean.nodes = [...clean.nodes].sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')));
  }
  // Rolling-upgrade & backward-compatibility: omitting default disabled `cloudSync`
  // ensures pre-cloudSync configs hash identically to upgraded configs with default disabled cloudSync.
  if (clean && typeof clean === 'object' && !Array.isArray(clean) && isDefaultCloudSync(clean.cloudSync)) {
    delete clean.cloudSync;
  }
  const canonicalJson = JSON.stringify(canonicalize(clean));
  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}
