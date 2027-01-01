// LAN Sync Module — Local Wi-Fi / LAN IPv4 Interface Discovery (node:os ONLY)

import os from 'node:os';
import { isLoopbackIp, isPrivateLanIp } from '../domain/securityPolicy.mjs';

export function listLocalLanAddresses() {
  const ifaces = os.networkInterfaces();
  const addresses = [];
  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      if (!isPrivateLanIp(entry.address) || isLoopbackIp(entry.address)) continue;
      const isWifi = /wi-?fi|wlan|wireless/i.test(ifaceName);
      addresses.push({
        interface: ifaceName,
        address: entry.address,
        netmask: entry.netmask || '255.255.255.0',
        isWifi,
      });
    }
  }
  // Prefer Wi-Fi interfaces first, then 192.168.x.x / 10.x.x.x
  addresses.sort((a, b) => {
    if (a.isWifi !== b.isWifi) return a.isWifi ? -1 : 1;
    const a192 = a.address.startsWith('192.168.') ? 0 : 1;
    const b192 = b.address.startsWith('192.168.') ? 0 : 1;
    return a192 - b192;
  });
  return addresses;
}

export function computeBroadcastAddresses() {
  const locals = listLocalLanAddresses();
  const targets = new Set(['255.255.255.255']);
  for (const item of locals) {
    const ipParts = item.address.split('.').map(Number);
    const maskParts = String(item.netmask || '255.255.255.0').split('.').map(Number);
    if (ipParts.length === 4 && maskParts.length === 4) {
      const bcast = ipParts.map((octet, idx) => (octet | (~maskParts[idx] & 255)) & 255).join('.');
      targets.add(bcast);
    }
  }
  return [...targets];
}
