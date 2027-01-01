// Weighted Fuzzy Hardware Fingerprinting Domain (CodeMeter SmartBind / IEC 62443 approach).
// - Filters OEM garbage placeholders, short strings (<4 chars), and repeated-character dummies
// - Requires >= 2 distinct hardware signals AND minimum collected weight >= 45
// - Stores ONLY keyed HMAC-SHA3-256 hashes of hardware signals (zero raw serial PII in DB)
// - Separates Telemetry (IP, ISP, MAC addresses) from Identity Binding (TPM, Motherboard, Disk, OS, CPU)
// - Supports both Current-vs-Incoming and Immutable-Origin-vs-Incoming scoring (blocks drift-walk).

import { createHash, createHmac } from 'node:crypto';
import { DOMAIN_SEPARATORS, LIMITS } from './constants.mjs';
import { badRequest } from './errors.mjs';

export const SIGNAL_WEIGHTS = Object.freeze({
  tpmEkHash: 40,
  motherboardUuid: 25,
  systemDiskSerial: 20,
  osMachineGuid: 10,
  cpuSignature: 5,
});

// High-weight anchor signals that cannot silently disappear during automatic hardware drift
export const HIGH_WEIGHT_ANCHOR_SIGNALS = Object.freeze(['tpmEkHash', 'motherboardUuid']);

const GARBAGE_PATTERNS = [
  /^$/,
  /^none$/i,
  /^null$/i,
  /^n\/a$/i,
  /^oem$/i,
  /^unknown$/i,
  /^default(\s+string)?$/i,
  /^to\s+be\s+filled\s+by\s+o\.?e\.?m\.?$/i,
  /^system\s+(serial\s+number|manufacturer|product\s+name)$/i,
  /^not\s+(specified|available|applicable)$/i,
  /^invalid$/i,
  /^1234567890?$/,
  /^[0f\-_\.\s]+$/i,
  /^(.)\1+$/, // Repeated single character e.g. 'AAAA', '11111111'
  /^0{8}-0{4}-0{4}-0{4}-0{12}$/i,
  /^f{8}-f{4}-f{4}-f{4}-f{12}$/i,
  /^03000200-0400-0500-0006-000700080009$/i, // Common AMI BIOS dummy UUID
];

const VM_HYPERVISOR_PATTERNS = [
  /vmware/i,
  /virtualbox/i,
  /vbox/i,
  /hyper-v/i,
  /microsoft\s+corporation\s+virtual/i,
  /qemu/i,
  /kvm/i,
  /proxmox/i,
  /xen/i,
  /parallels/i,
  /bhyve/i,
  /amazon\s+ec2/i,
  /google\s+compute/i,
];

export function sanitizeHardwareValue(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 256);
  const alnumOnly = cleaned.replace(/[^A-Za-z0-9]/g, '');
  if (alnumOnly.length < 4) return null;
  for (const re of GARBAGE_PATTERNS) {
    if (re.test(cleaned) || re.test(alnumOnly)) return null;
  }
  return cleaned.toUpperCase();
}

function hmacSignal(pepper, signalName, cleanValue) {
  return createHmac('sha3-256', pepper)
    .update(DOMAIN_SEPARATORS.HW_SIGNAL_HMAC)
    .update(signalName)
    .update('\0')
    .update(cleanValue)
    .digest('hex');
}

export function detectVirtualization(rawHw) {
  if (rawHw.isVm === true) {
    return {
      isVm: true,
      hypervisor: typeof rawHw.hypervisor === 'string' ? rawHw.hypervisor.trim().slice(0, 80) : 'detected',
    };
  }
  const probeStrings = [
    rawHw.hypervisor,
    rawHw.biosVendor,
    rawHw.systemManufacturer,
    rawHw.systemModel,
    rawHw.motherboardSerial,
    rawHw.motherboardUuid,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');

  for (const re of VM_HYPERVISOR_PATTERNS) {
    if (re.test(probeStrings)) {
      const m = probeStrings.match(re);
      return { isVm: true, hypervisor: m ? m[0] : 'vm' };
    }
  }
  return { isVm: false, hypervisor: '' };
}

/**
 * Normalize & keyed-hash hardware signals.
 * @param {Record<string, any>} rawHw
 * @param {string | Buffer} pepper
 */
export function buildHardwareProfile(rawHw, pepper) {
  if (!rawHw || typeof rawHw !== 'object' || Array.isArray(rawHw)) {
    throw badRequest('INVALID_HARDWARE_SIGNALS', 'Hardware signals must be a JSON object.');
  }
  if (!pepper || (typeof pepper !== 'string' && !Buffer.isBuffer(pepper))) {
    throw new Error('Hardware fingerprint pepper is required.');
  }

  const mbUuidClean = sanitizeHardwareValue(rawHw.motherboardUuid);
  const mbSerialClean = sanitizeHardwareValue(rawHw.motherboardSerial);
  const combinedMb = mbUuidClean && mbSerialClean
    ? `${mbUuidClean}|${mbSerialClean}`
    : (mbUuidClean || mbSerialClean || null);

  const cleanSignals = {
    tpmEkHash: sanitizeHardwareValue(rawHw.tpmEkHash),
    motherboardUuid: combinedMb,
    systemDiskSerial: sanitizeHardwareValue(rawHw.systemDiskSerial || rawHw.diskSerial),
    osMachineGuid: sanitizeHardwareValue(rawHw.osMachineGuid || rawHw.deviceId || rawHw.machineGuid),
    cpuSignature: sanitizeHardwareValue(rawHw.cpuSignature || rawHw.cpuId),
  };

  let collectedWeight = 0;
  let distinctCount = 0;
  const hashedSignals = {};
  for (const [key, weight] of Object.entries(SIGNAL_WEIGHTS)) {
    const val = cleanSignals[key];
    if (val) {
      hashedSignals[key] = hmacSignal(pepper, key, val);
      collectedWeight += weight;
      distinctCount += 1;
    } else {
      hashedSignals[key] = null;
    }
  }

  if (
    distinctCount < LIMITS.HW_MIN_DISTINCT_SIGNALS ||
    collectedWeight < LIMITS.HW_MIN_COLLECTED_WEIGHT
  ) {
    throw badRequest(
      'INSUFFICIENT_HARDWARE_SIGNALS',
      `Hardware fingerprint requires at least ${LIMITS.HW_MIN_DISTINCT_SIGNALS} distinct valid signals and weight >= ${LIMITS.HW_MIN_COLLECTED_WEIGHT} (got ${distinctCount} signals, weight ${collectedWeight}).`
    );
  }

  // Telemetry-only MAC addresses (hashed for audit correlation, NEVER used in binding score)
  const rawMacs = Array.isArray(rawHw.macAddresses)
    ? rawHw.macAddresses
    : (typeof rawHw.macAddress === 'string' ? [rawHw.macAddress] : []);
  const macHashes = [];
  const seenMacs = new Set();
  for (const mac of rawMacs.slice(0, 16)) {
    if (typeof mac !== 'string') continue;
    const normMac = mac.trim().toUpperCase().replace(/[^0-9A-F]/g, '');
    if (normMac.length === 12 && normMac !== '000000000000' && !seenMacs.has(normMac)) {
      seenMacs.add(normMac);
      macHashes.push(hmacSignal(pepper, 'mac', normMac));
    }
  }
  macHashes.sort();

  const vmInfo = detectVirtualization(rawHw);

  const compositeInput = Object.keys(SIGNAL_WEIGHTS)
    .sort()
    .map((k) => `${k}=${hashedSignals[k] || ''}`)
    .join('|');
  const fingerprintHash = createHash('sha3-256')
    .update(DOMAIN_SEPARATORS.HW_SIGNAL_HMAC)
    .update(compositeInput)
    .digest('hex');

  const localHostAnchor = computeLocalHostAnchor(rawHw);

  return {
    fingerprintHash,
    localHostAnchor,
    collectedWeight,
    distinctCount,
    isVm: vmInfo.isVm,
    hypervisor: vmInfo.hypervisor,
    signals: {
      ...hashedSignals,
      macHashes,
      isVm: vmInfo.isVm,
      hypervisor: vmInfo.hypervisor,
    },
  };
}

/**
 * Compute deterministic client-verifiable hardware anchor (byte-for-byte parity with Rust `vault.rs`).
 * Embedded inside PQC-signed `.ngxlic` certificates to prevent offline cross-PC `.ngxlic` cloning.
 */
export function computeLocalHostAnchor(rawHw) {
  const canonical = [
    'NGX-LOCAL-HOST-V2',
    rawHw?.tpmEkHash || rawHw?.tpmEkPubHash || '',
    rawHw?.motherboardUuid || rawHw?.smbiosUuid || '',
    rawHw?.systemDiskSerial || rawHw?.diskSerial || '',
    rawHw?.osMachineGuid || rawHw?.deviceId || rawHw?.machineGuid || '',
  ].join('|');
  return createHash('sha3-256').update(canonical, 'utf8').digest('hex');
}

/**
 * Compute fuzzy similarity score (0..100) between a stored activation profile and an incoming profile.
 */
export function scoreHardwareMatch(storedSignals, incomingSignals) {
  if (!storedSignals || !incomingSignals) {
    return {
      score: 0,
      matchedKeys: [],
      mismatchedKeys: [],
      droppedAnchors: [],
      comparedWeight: 0,
    };
  }

  let comparedWeight = 0;
  let matchedWeight = 0;
  const matchedKeys = [];
  const mismatchedKeys = [];
  const droppedAnchors = [];

  for (const [key, weight] of Object.entries(SIGNAL_WEIGHTS)) {
    const a = typeof storedSignals[key] === 'string' && storedSignals[key] ? storedSignals[key] : null;
    const b = typeof incomingSignals[key] === 'string' && incomingSignals[key] ? incomingSignals[key] : null;
    if (!a && !b) continue;
    comparedWeight += weight;
    if (a && b && a === b) {
      matchedWeight += weight;
      matchedKeys.push(key);
    } else {
      mismatchedKeys.push(key);
      if (a && !b && HIGH_WEIGHT_ANCHOR_SIGNALS.includes(key)) {
        droppedAnchors.push(key);
      }
    }
  }

  if (comparedWeight === 0) {
    return {
      score: 0,
      matchedKeys,
      mismatchedKeys,
      droppedAnchors,
      comparedWeight: 0,
    };
  }

  const score = Math.round((matchedWeight / comparedWeight) * 100);
  return { score, matchedKeys, mismatchedKeys, droppedAnchors, comparedWeight };
}
