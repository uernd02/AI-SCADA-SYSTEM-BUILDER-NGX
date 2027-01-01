// LAN Sync Module — Authenticated Same-Wi-Fi UDP Peer Discovery (node:dgram ONLY)
// Never broadcasts the raw secret; signs presence packets with HMAC-SHA256 + secretHint.

import dgram from 'node:dgram';
import { LAN_SYNC_PROTOCOL_VERSION, SYNC_LIMITS } from '../domain/contracts.mjs';
import { isLoopbackIp, isPrivateLanIp, normalizeRemoteIp } from '../domain/securityPolicy.mjs';
import { computeSecretHint, signDiscoveryPacket, verifyDiscoveryPacket } from './cryptoAuth.mjs';
import { computeBroadcastAddresses } from './networkInfo.mjs';

export function createUdpDiscovery({ getConfig, onPeerDiscovered, onLog = () => {} }) {
  let socket = null;
  let timer = null;
  let boundPort = null;

  function sendBeacon() {
    if (!socket) return;
    const cfg = getConfig();
    if (!cfg.enabled || !cfg.discoveryEnabled || !cfg.hasSecret) return;

    const basePacket = {
      v: LAN_SYNC_PROTOCOL_VERSION,
      nodeId: cfg.nodeId,
      nodeName: cfg.nodeName,
      syncPort: cfg.syncPort,
      ts: Date.now(),
      hint: computeSecretHint(cfg.syncSecret),
    };
    const packet = {
      ...basePacket,
      sig: signDiscoveryPacket(basePacket, cfg.syncSecret),
    };
    const buf = Buffer.from(JSON.stringify(packet), 'utf8');
    const targets = computeBroadcastAddresses();

    for (const target of targets) {
      try {
        socket.send(buf, 0, buf.length, cfg.discoveryPort, target);
      } catch {
        // Ignore transient interface send errors
      }
    }
  }

  return {
    start() {
      const cfg = getConfig();
      if (!cfg.enabled || !cfg.discoveryEnabled || !cfg.hasSecret) {
        this.stop();
        return false;
      }
      if (socket && boundPort === cfg.discoveryPort) {
        return true;
      }
      this.stop();

      try {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', (err) => {
          onLog('WARN', 'UDP_DISCOVERY_ERR', null, `Discovery socket error: ${err?.message || err}`);
        });
        sock.on('message', (msg, rinfo) => {
          try {
            const current = getConfig();
            if (!current.enabled || !current.discoveryEnabled || !current.hasSecret) return;
            const remoteIp = normalizeRemoteIp(rinfo.address);
            if (!isPrivateLanIp(remoteIp) || isLoopbackIp(remoteIp)) return;
            if (msg.length > 2048) return;

            const parsed = JSON.parse(msg.toString('utf8'));
            if (!parsed || parsed.nodeId === current.nodeId) return;
            if (!verifyDiscoveryPacket(parsed, current.syncSecret)) return;

            const syncPort = Number(parsed.syncPort);
            if (!Number.isInteger(syncPort) || syncPort < SYNC_LIMITS.MIN_PORT || syncPort > SYNC_LIMITS.MAX_PORT) return;

            const peerUrl = `http://${remoteIp}:${syncPort}`;
            onPeerDiscovered({
              peerUrl,
              peerNodeId: String(parsed.nodeId),
              peerName: String(parsed.nodeName || remoteIp).slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH),
              remoteIp,
              syncPort,
            });
          } catch {
            // Drop malformed packets silently
          }
        });

        sock.bind(cfg.discoveryPort, '0.0.0.0', () => {
          try { sock.setBroadcast(true); } catch {}
          boundPort = cfg.discoveryPort;
          sendBeacon();
          timer = setInterval(sendBeacon, SYNC_LIMITS.DISCOVERY_INTERVAL_MS);
          if (typeof timer.unref === 'function') timer.unref();
        });
        socket = sock;
        return true;
      } catch (err) {
        onLog('WARN', 'UDP_DISCOVERY_START_FAIL', null, `Could not start UDP discovery: ${err?.message || err}`);
        return false;
      }
    },

    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (socket) {
        try { socket.close(); } catch {}
        socket = null;
      }
      boundPort = null;
    },

    isRunning() {
      return Boolean(socket);
    },
  };
}
