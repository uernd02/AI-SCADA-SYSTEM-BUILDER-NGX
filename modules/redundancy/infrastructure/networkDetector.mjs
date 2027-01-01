// Pure-Node OS Network Interface Detector (Infrastructure Layer Adapter).
// Hexagonal Architecture Rule: Infrastructure adapter depending ONLY on Node.js built-in `node:os`
// (ZERO shell spawn, ZERO external dependencies, cross-platform Windows/Linux/macOS).
// IEC 62443 Security Note: Local NIC inventory is strictly admin-only via transport/http.mjs
// and must NEVER be exposed on pre-auth endpoints.

import os from 'node:os';

const VIRTUAL_OR_BRIDGE_PREFIX_RE = /^(vethernet|veth|docker|br-|virbr|vmnet|vboxnet|podman|cni|flannel|kube|lo\b)/i;
const VIRTUAL_OR_BRIDGE_KEYWORD_RE = /\b(wsl|hyper-v|virtualbox|vmware|loopback|default switch)\b/i;

const VPN_NAME_RE = /(^|\b|_|-)(vpn|tun\d*|tap\d*|utun\d*|wg\d*|wireguard|tailscale|zerotier|zt[a-z0-9]+|openvpn|nordlynx|proton|hamachi|cscotun|anyconnect|forti|ppp\d*|ipsec|l2tp)(\b|_|-|$)/i;
const WIFI_NAME_RE = /(^(wl[a-z0-9]+|wifi\d*)$)|(wi-?fi|wireless|wlan|airport)/i;
const ETHERNET_NAME_RE = /(^(eth\d*|en[opxs]\w*|en\d+|em\d+|p\d+p\d+|lan\d*)$)|((^|\b|_|-)(ethernet|local area connection|lan)(\b|_|-|\d|$))/i;

/**
 * Parse a dotted-quad IPv4 string into 4 validated octet integers (0..255).
 * Returns null if the input is not a strict IPv4 address.
 *
 * @param {string} ip
 * @returns {number[] | null}
 */
function parseIpv4Octets(ip) {
  if (typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets;
}

/**
 * Classify an OS network interface name across Windows, Linux, and macOS.
 * Virtual hypervisor/container bridges (vEthernet, WSL, Docker, VMware, VirtualBox)
 * are classified as 'other' so physical industrial NICs sort ahead of virtual switches.
 *
 * @param {string} name
 * @returns {'ethernet' | 'wifi' | 'vpn' | 'other'}
 */
export function classifyInterfaceKind(name) {
  const clean = String(name || '').trim();
  if (!clean) return 'other';

  if (VPN_NAME_RE.test(clean)) return 'vpn';
  if (WIFI_NAME_RE.test(clean)) return 'wifi';

  // Keep hypervisor/container virtual switches out of 'ethernet' priority slot
  if (VIRTUAL_OR_BRIDGE_PREFIX_RE.test(clean) || VIRTUAL_OR_BRIDGE_KEYWORD_RE.test(clean)) {
    return 'other';
  }

  if (ETHERNET_NAME_RE.test(clean)) return 'ethernet';
  return 'other';
}

/**
 * Check whether an IPv4 address belongs to RFC 1918 private LAN space:
 * 10.0.0.0/8, 172.16.0.0/12, or 192.168.0.0/16.
 *
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateIpv4(ip) {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  if (octets[0] === 10) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  return false;
}

/**
 * Check whether an IPv4 address is loopback (127.0.0.0/8),
 * link-local / APIPA / cloud metadata (169.254.0.0/16), or unspecified (0.0.0.0/8).
 *
 * @param {string} ip
 * @returns {boolean}
 */
export function isLinkLocalOrLoopbackIpv4(ip) {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  if (octets[0] === 127) return true;
  if (octets[0] === 169 && octets[1] === 254) return true;
  if (octets[0] === 0) return true;
  return false;
}

/**
 * Compute deterministic ranking score for industrial SCADA cluster selection:
 *   0: Private Ethernet (industrial PLC / OT LAN standard)
 *   1: Private Wi-Fi
 *   2: Other private IPv4 (bonded/VLAN/virtual)
 *   3: Private VPN tunnel
 *   4..7: Public IPv4 (useful on cloud VPS deployments), ordered Ethernet -> Wi-Fi -> other -> VPN
 *
 * @param {{ isPrivate: boolean, kind: string }} item
 * @returns {number}
 */
function interfaceSortRank(item) {
  const kindOffset =
    item.kind === 'ethernet' ? 0
      : item.kind === 'wifi' ? 1
        : item.kind === 'other' ? 2
          : 3;
  return (item.isPrivate ? 0 : 4) + kindOffset;
}

/**
 * Detect non-internal, non-link-local IPv4 network interfaces on the local host
 * and build suggested SCADA cluster node base URLs sorted deterministically.
 *
 * @param {{
 *   port?: number | string,
 *   protocol?: string,
 *   interfaces?: Record<string, any[]>,
 *   hostname?: string,
 * }} [options]
 * @returns {{
 *   hostname: string,
 *   listeningPort: number,
 *   protocol: 'http' | 'https',
 *   interfaces: Array<{
 *     interfaceName: string,
 *     address: string,
 *     netmask: string,
 *     cidr: string,
 *     kind: 'ethernet' | 'wifi' | 'vpn' | 'other',
 *     isPrivate: boolean,
 *     suggestedBaseUrl: string,
 *   }>,
 *   recommendedBaseUrl: string,
 * }}
 */
export function detectLocalNetworkInterfaces({
  port = 4800,
  protocol = 'http',
  interfaces = os.networkInterfaces(),
  hostname = os.hostname(),
} = {}) {
  const parsedPort = Number(port);
  const safePort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
    ? parsedPort
    : 4800;

  const rawProto = String(protocol || 'http').trim().toLowerCase().replace(/:$/, '');
  const cleanProto = rawProto === 'https' ? 'https' : 'http';

  const candidates = [];
  if (interfaces && typeof interfaces === 'object') {
    for (const [interfaceName, entries] of Object.entries(interfaces)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || entry.internal) continue;
        if (entry.family !== 'IPv4' && entry.family !== 4) continue;
        const address = typeof entry.address === 'string' ? entry.address.trim() : '';
        if (!parseIpv4Octets(address)) continue;
        if (isLinkLocalOrLoopbackIpv4(address)) continue;

        const kind = classifyInterfaceKind(interfaceName);
        const isPrivate = isPrivateIpv4(address);

        candidates.push({
          interfaceName: String(interfaceName),
          address,
          netmask: typeof entry.netmask === 'string' ? entry.netmask : '',
          cidr: typeof entry.cidr === 'string' ? entry.cidr : '',
          kind,
          isPrivate,
          suggestedBaseUrl: `${cleanProto}://${address}:${safePort}`,
        });
      }
    }
  }

  candidates.sort((a, b) => {
    const rankDiff = interfaceSortRank(a) - interfaceSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    const nameDiff = a.interfaceName.localeCompare(b.interfaceName);
    if (nameDiff !== 0) return nameDiff;
    return a.address.localeCompare(b.address);
  });

  // Deduplicate identical IPv4 addresses while preserving the highest-ranked interface entry
  const seenAddresses = new Set();
  const sortedList = [];
  for (const item of candidates) {
    if (seenAddresses.has(item.address)) continue;
    seenAddresses.add(item.address);
    sortedList.push(item);
  }

  return {
    hostname: String(hostname || ''),
    listeningPort: safePort,
    protocol: cleanProto,
    interfaces: sortedList,
    recommendedBaseUrl: sortedList[0]?.suggestedBaseUrl || '',
  };
}
