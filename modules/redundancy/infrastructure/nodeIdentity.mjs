// Node Identity Resolver for N-Node Redundancy Clusters.
// Deterministically resolves which entry in config.nodes represents this host process.
// Fail-closed on misconfiguration or ambiguous identity matches.

import os from 'node:os';

function stripIpv6Brackets(hostname) {
  const s = String(hostname || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) {
    return s.slice(1, -1);
  }
  return s;
}

function stripIpv6Zone(addr) {
  const s = String(addr || '').trim().toLowerCase();
  const pct = s.indexOf('%');
  return pct === -1 ? s : s.slice(0, pct);
}

function parseUrlEndpoint(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = stripIpv6Brackets(parsed.hostname);
    const port = parsed.port
      ? Number(parsed.port)
      : (parsed.protocol === 'https:' ? 443 : 80);
    return { host, port };
  } catch {
    return null;
  }
}

function isLoopbackHost(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function collectLocalAddresses(interfaces) {
  const nonInternal = new Set();
  const internal = new Set();

  if (!interfaces || typeof interfaces !== 'object') {
    return { nonInternal, internal };
  }

  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const iface of entries) {
      if (!iface || typeof iface.address !== 'string' || !iface.address.trim()) continue;
      const normalized = stripIpv6Zone(iface.address);
      if (iface.internal) {
        internal.add(normalized);
      } else {
        nonInternal.add(normalized);
      }
    }
  }

  return { nonInternal, internal };
}

function getNodeEndpoints(node) {
  const endpoints = [];
  const base = parseUrlEndpoint(node?.baseUrl);
  if (base) endpoints.push({ kind: 'baseUrl', ...base });
  const sync = parseUrlEndpoint(node?.syncUrl);
  if (sync) endpoints.push({ kind: 'syncUrl', ...sync });
  return endpoints;
}

/**
 * Resolve which node ID in `config.nodes` represents the local runtime instance.
 *
 * Resolution priority:
 * 1. `env.REDUNDANCY_NODE_ID` (exact match in `config.nodes`; fails closed if set to an unknown ID).
 * 2. Local non-internal IPv4/IPv6 network interface address (+ listening port when provided) matching
 *    a node's `baseUrl` or `syncUrl` hostname+port (with loopback+port fallback when port is explicit).
 * 3. Case-insensitive OS `hostname` matching node `id`, `name`, or URL hostname (disambiguated by port if provided).
 *
 * @param {Record<string, any>} config
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   interfaces?: Record<string, any[]>,
 *   hostname?: string,
 *   port?: number | string | null,
 * }} [options]
 * @returns {{ ok: true, nodeId: string, matchedBy: string } | { ok: false, reason: string }}
 */
export function resolveLocalNodeId(
  config,
  {
    env = process.env,
    interfaces = os.networkInterfaces(),
    hostname = os.hostname(),
    port,
  } = {}
) {
  const nodes = Array.isArray(config?.nodes) ? config.nodes : [];
  const rawEnvId = typeof env?.REDUNDANCY_NODE_ID === 'string'
    ? env.REDUNDANCY_NODE_ID.trim()
    : '';

  // Priority 1: Explicit environment variable (fail-closed if invalid)
  if (rawEnvId) {
    const matched = nodes.find((n) => n && n.id === rawEnvId);
    if (!matched) {
      return {
        ok: false,
        reason: `REDUNDANCY_NODE_ID "${rawEnvId}" does not match any configured cluster node`,
      };
    }
    return {
      ok: true,
      nodeId: matched.id,
      matchedBy: 'env',
    };
  }

  if (nodes.length === 0) {
    return {
      ok: false,
      reason: 'No cluster nodes are configured in redundancy config',
    };
  }

  const parsedPort = port !== undefined && port !== null && port !== ''
    ? Number(port)
    : null;
  const hasPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535;

  // Priority 2: Match local non-internal IPv4/IPv6 interface addresses (+ listening port)
  const { nonInternal, internal } = collectLocalAddresses(interfaces);
  const nonInternalMatches = new Set();

  for (const node of nodes) {
    const endpoints = getNodeEndpoints(node);
    for (const ep of endpoints) {
      if (!nonInternal.has(ep.host)) continue;
      if (hasPort && ep.port !== parsedPort) continue;
      nonInternalMatches.add(node.id);
    }
  }

  if (nonInternalMatches.size === 1) {
    return {
      ok: true,
      nodeId: [...nonInternalMatches][0],
      matchedBy: 'interface',
    };
  }
  if (nonInternalMatches.size > 1) {
    return {
      ok: false,
      reason: `Ambiguous interface identity match across multiple nodes: ${[...nonInternalMatches].join(', ')}`,
    };
  }

  // Priority 2b: Explicit port + loopback address match (supports multi-process local benching)
  if (hasPort) {
    const loopbackMatches = new Set();
    for (const node of nodes) {
      const endpoints = getNodeEndpoints(node);
      for (const ep of endpoints) {
        const isLocalAddr = isLoopbackHost(ep.host) || internal.has(ep.host);
        if (isLocalAddr && ep.port === parsedPort) {
          loopbackMatches.add(node.id);
        }
      }
    }
    if (loopbackMatches.size === 1) {
      return {
        ok: true,
        nodeId: [...loopbackMatches][0],
        matchedBy: 'interface',
      };
    }
    if (loopbackMatches.size > 1) {
      return {
        ok: false,
        reason: `Ambiguous loopback+port identity match across multiple nodes: ${[...loopbackMatches].join(', ')}`,
      };
    }
  }

  // Priority 3: Case-insensitive hostname match against node id, name, or URL hostname
  const localHostLower = String(hostname || '').trim().toLowerCase();
  if (localHostLower) {
    const shortHostLower = localHostLower.includes('.')
      ? localHostLower.split('.')[0]
      : localHostLower;

    const exactMatches = new Set();
    const shortMatches = new Set();

    for (const node of nodes) {
      const idLower = String(node?.id || '').trim().toLowerCase();
      const nameLower = String(node?.name || '').trim().toLowerCase();
      const endpoints = getNodeEndpoints(node);

      const urlExact = endpoints.some((ep) => ep.host === localHostLower && (!hasPort || ep.port === parsedPort));
      const urlShort = endpoints.some((ep) => ep.host === shortHostLower && (!hasPort || ep.port === parsedPort));

      if (idLower === localHostLower || nameLower === localHostLower || urlExact) {
        exactMatches.add(node.id);
      } else if (idLower === shortHostLower || nameLower === shortHostLower || urlShort) {
        shortMatches.add(node.id);
      }
    }

    if (exactMatches.size === 1) {
      return {
        ok: true,
        nodeId: [...exactMatches][0],
        matchedBy: 'hostname',
      };
    }
    if (exactMatches.size > 1) {
      return {
        ok: false,
        reason: `Ambiguous hostname identity match across multiple nodes: ${[...exactMatches].join(', ')}`,
      };
    }
    if (shortMatches.size === 1) {
      return {
        ok: true,
        nodeId: [...shortMatches][0],
        matchedBy: 'hostname',
      };
    }
    if (shortMatches.size > 1) {
      return {
        ok: false,
        reason: `Ambiguous short-hostname identity match across multiple nodes: ${[...shortMatches].join(', ')}`,
      };
    }
  }

  return {
    ok: false,
    reason: 'Unable to resolve local node identity from REDUNDANCY_NODE_ID, network interfaces, or hostname',
  };
}
