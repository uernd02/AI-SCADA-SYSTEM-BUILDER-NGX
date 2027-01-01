// Pure Three.js Procedural 3D PBR Models for Control & Automation Catalog Devices
// (VFD, PLC, HMI, Servo Drive, Servo System, Electrical Energy Meter).
// Renders brand-authentic hardware enclosures, DIN rails, heatsinks, terminals, RJ45 ports,
// rotating Servo shafts (part_rotor), status LEDs (part_status_led), and high-resolution
// CanvasTexture faceplates displaying the real Brand Name, Model Number, and live telemetry.

import * as THREE from 'three';

const AUTOMATION_KINDS = Object.freeze(new Set([
  'vfd',
  'energymeter',
  'servo',
  'servodrive',
  'hmi',
  'plc',
]));

export function isAutomationKind(kind) {
  return AUTOMATION_KINDS.has(String(kind || '').toLowerCase());
}

function hexToInt(hex, fallback = 0x2c353d) {
  const clean = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  return parseInt(clean, 16);
}

function makeMatFactory() {
  const cache = new Map();
  return function mat(key, colorHex, metalness = 0.35, roughness = 0.42, extra = null) {
    if (cache.has(key)) return cache.get(key);
    const m = new THREE.MeshStandardMaterial({
      color: typeof colorHex === 'number' ? colorHex : hexToInt(colorHex),
      metalness,
      roughness,
      ...(extra || {}),
    });
    m.name = key;
    cache.set(key, m);
    return m;
  };
}

function makeBuilder(root) {
  const box = (mat, x, y, z, w, h, d, name = '') => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    if (name) mesh.name = name;
    root.add(mesh);
    return mesh;
  };
  const cyl = (mat, x, y, z, r, len, axis = 'y', segs = 20, name = '') => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, segs), mat);
    mesh.position.set(x, y, z);
    if (axis === 'x') mesh.rotation.z = -Math.PI / 2;
    if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    if (name) mesh.name = name;
    root.add(mesh);
    return mesh;
  };
  const sphere = (mat, x, y, z, r, name = '') => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mat);
    mesh.position.set(x, y, z);
    if (name) mesh.name = name;
    root.add(mesh);
    return mesh;
  };
  return { box, cyl, sphere };
}

/**
 * Create a crisp high-resolution CanvasTexture plane mounted on a 3D hardware faceplate.
 * Safely no-ops in headless Node environments where `document` does not exist.
 */
function createFaceplatePlane(parent, {
  width,
  height,
  x,
  y,
  z,
  rotX = 0,
  canvasW = 512,
  canvasH = 256,
  draw,
  emissive = false,
}) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  const renderFn = (liveValue = null) => {
    ctx.clearRect(0, 0, canvasW, canvasH);
    draw(ctx, canvasW, canvasH, liveValue);
    texture.needsUpdate = true;
  };
  renderFn(null);

  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    metalness: emissive ? 0.08 : 0.16,
    roughness: emissive ? 0.25 : 0.42,
    ...(emissive ? { emissive: new THREE.Color(0xffffff), emissiveMap: texture, emissiveIntensity: 0.35 } : {}),
  });
  mat.name = 'faceplate_canvas';

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
  mesh.position.set(x, y, z);
  if (rotX) mesh.rotation.x = rotX;
  mesh.userData.setReading = (val) => renderFn(val);
  parent.add(mesh);
  return mesh;
}

function addBaseSkid(root, matFn, accentHex, w = 1.6, d = 1.1) {
  const { box, cyl } = makeBuilder(root);
  const iron = matFn('skid_iron', 0x26333e, 0.65, 0.42);
  const accent = matFn('skid_accent', accentHex, 0.35, 0.38);
  const bolt = matFn('skid_bolt', 0xc2ccd1, 0.82, 0.25);

  box(iron, 0, 0.04, 0, w, 0.08, d);
  box(accent, 0, 0.048, d * 0.5 + 0.005, w, 0.036, 0.012);
  box(accent, 0, 0.048, -d * 0.5 - 0.005, w, 0.036, 0.012);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cyl(bolt, sx * (w * 0.44), 0.092, sz * (d * 0.42), 0.026, 0.024, 'y', 6);
    }
  }
}

function addStatusLed(root, x, y, z, radius = 0.036) {
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 14, 10),
    new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x16a34a,
      emissiveIntensity: 0.55,
      roughness: 0.25,
      metalness: 0.1,
    })
  );
  led.name = 'part_status_led';
  led.position.set(x, y, z);
  root.add(led);
  return led;
}

function addDinRailBackplane(root, matFn, width = 1.56, yCenter = 0.88, zBack = -0.26) {
  const { box, cyl } = makeBuilder(root);
  const backplate = matFn('backplate', 0x3b4854, 0.62, 0.45);
  const rail = matFn('din_rail', 0xb8c4cc, 0.82, 0.26);
  const dark = matFn('din_slot', 0x1e2830, 0.4, 0.5);

  // Steel mounting stanchions + backplate
  for (const sx of [-1, 1]) {
    box(backplate, sx * (width * 0.42), yCenter * 0.54, zBack - 0.04, 0.09, yCenter * 1.06, 0.06);
  }
  // 35mm DIN rail channel
  box(rail, 0, yCenter, zBack, width, 0.14, 0.035);
  box(rail, 0, yCenter + 0.055, zBack + 0.025, width, 0.026, 0.04);
  box(rail, 0, yCenter - 0.055, zBack + 0.025, width, 0.026, 0.04);
  for (let i = -4; i <= 4; i++) {
    box(dark, i * (width * 0.1), yCenter, zBack + 0.019, 0.075, 0.038, 0.008);
  }
  cyl(rail, -width * 0.45, yCenter, zBack + 0.02, 0.018, 0.02, 'z', 8);
  cyl(rail, width * 0.45, yCenter, zBack + 0.02, 0.018, 0.02, 'z', 8);
}

function addScrewTerminals(root, matFn, xCenter, y, z, count, span, blockHex = 0x1b6e4b) {
  const { box, cyl } = makeBuilder(root);
  const blockMat = matFn(`term_${blockHex}`, blockHex, 0.25, 0.5);
  const screwMat = matFn('screw_silver', 0xd0d8de, 0.85, 0.22);

  box(blockMat, xCenter, y, z, span + 0.06, 0.09, 0.11);
  const step = count > 1 ? span / (count - 1) : 0;
  for (let i = 0; i < count; i++) {
    const sx = xCenter - span * 0.5 + i * step;
    cyl(screwMat, sx, y, z + 0.058, 0.018, 0.014, 'z', 10);
  }
}

function addRj45Port(root, matFn, x, y, z) {
  const { box } = makeBuilder(root);
  const shell = matFn('rj45_shell', 0x9aa6b0, 0.82, 0.28);
  const hole = matFn('rj45_hole', 0x090e13, 0.1, 0.7);
  const green = matFn('led_g', 0x22c55e, 0.1, 0.2, { emissive: 0x22c55e, emissiveIntensity: 0.6 });
  const amber = matFn('led_a', 0xf59e0b, 0.1, 0.2, { emissive: 0xf59e0b, emissiveIntensity: 0.5 });

  box(shell, x, y, z, 0.11, 0.10, 0.045);
  box(hole, x, y - 0.004, z + 0.018, 0.074, 0.062, 0.02);
  box(green, x - 0.036, y + 0.035, z + 0.024, 0.018, 0.014, 0.008);
  box(amber, x + 0.036, y + 0.035, z + 0.024, 0.018, 0.014, 0.008);
}

// ---------------------------------------------------------------------------
// 1. VFD (Variable Frequency Drive)
// ---------------------------------------------------------------------------
function buildVfd3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box, cyl } = makeBuilder(root);

  const bodyMat = matFn('body', spec.bodyHex, 0.28, 0.42);
  const panelMat = matFn('panel', spec.panelHex, 0.25, 0.45);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const sinkMat = matFn('heatsink', 0x5c6770, 0.82, 0.32);
  const darkMat = matFn('dark_trim', 0x161f27, 0.22, 0.52);
  const greenBtn = matFn('btn_green', 0x16a34a, 0.2, 0.4);
  const redBtn = matFn('btn_red', 0xdc2626, 0.2, 0.4);
  const keyMat = matFn('btn_key', 0x3b4754, 0.25, 0.45);
  const metalMat = matFn('metal', 0xb8c2c8, 0.85, 0.25);

  addBaseSkid(root, matFn, spec.accentHex, 1.35, 0.96);

  // Rear extruded aluminium heatsink block + 11 vertical fins
  box(sinkMat, 0, 0.98, -0.22, 0.86, 1.66, 0.22);
  for (let i = -5; i <= 5; i++) {
    box(sinkMat, i * 0.078, 0.98, -0.35, 0.022, 1.64, 0.14);
  }

  // Front molded VFD chassis
  box(bodyMat, 0, 0.98, 0.06, 0.92, 1.72, 0.38, 'part_casing');
  box(panelMat, 0, 0.98, 0.26, 0.84, 1.62, 0.04);
  // Top brand accent header bar
  box(accentMat, 0, 1.69, 0.282, 0.84, 0.20, 0.025);

  // Front high-res Brand + Model + Display faceplate
  const form = spec.formFactor || 'vfd-compact';
  createFaceplatePlane(root, {
    width: 0.78,
    height: 0.74,
    x: 0,
    y: 1.40,
    z: 0.298,
    canvasW: 512,
    canvasH: 486,
    emissive: true,
    draw(ctx, W, H, liveVal) {
      const isAbb = form === 'vfd-abb';
      const isSiemens = form === 'vfd-siemens';
      // Header bar with brand name
      ctx.fillStyle = spec.accentHex || '#009999';
      ctx.fillRect(0, 0, W, 122);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 58px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(spec.shortBrand || spec.brand || 'VFD').toUpperCase(), W / 2, 82, W - 40);

      // Model nameplate strip
      ctx.fillStyle = isAbb ? '#e2e8f0' : '#141e27';
      ctx.fillRect(0, 122, W, 86);
      ctx.fillStyle = isAbb ? '#0f172a' : '#e2e8f0';
      ctx.font = '700 40px monospace';
      ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 18), W / 2, 178, W - 36);

      // Display bezel
      ctx.fillStyle = '#0d141a';
      ctx.fillRect(24, 232, W - 48, 224);

      const readingStr = Number.isFinite(Number(liveVal)) ? Number(liveVal).toFixed(1) : '50.0';

      if (isSiemens) {
        ctx.fillStyle = '#89c4d4';
        ctx.fillRect(42, 252, W - 84, 184);
        ctx.fillStyle = '#09232e';
        ctx.font = '700 32px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('OUT FREQ', 62, 300);
        ctx.font = '800 94px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`${readingStr} Hz`, W - 62, 405);
      } else if (isAbb) {
        ctx.fillStyle = '#dbeafe';
        ctx.fillRect(42, 252, W - 84, 184);
        ctx.fillStyle = '#0f172a';
        ctx.font = '700 30px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('LOCAL · READY', 62, 298);
        ctx.font = '800 92px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`${readingStr} Hz`, W - 62, 404);
      } else {
        // Classic glowing red 7-segment LED VFD display
        ctx.fillStyle = '#080b0f';
        ctx.fillRect(42, 252, W - 84, 184);
        ctx.fillStyle = '#f97316';
        ctx.font = '700 30px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('RUN  Hz', 62, 300);
        ctx.fillStyle = '#ef4444';
        ctx.font = '800 104px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(readingStr, W - 64, 408);
      }
    },
  });

  // Physical 3D Operator Keypad & Knob below display
  box(darkMat, 0, 0.84, 0.285, 0.72, 0.34, 0.045);
  if (form === 'vfd-compact') {
    // Tactile RUN/STOP/MODE/SET buttons + 3D knurled frequency potentiometer knob
    box(greenBtn, -0.22, 0.90, 0.315, 0.14, 0.09, 0.025);
    box(redBtn, -0.05, 0.90, 0.315, 0.14, 0.09, 0.025);
    box(keyMat, -0.22, 0.77, 0.315, 0.14, 0.09, 0.025);
    box(keyMat, -0.05, 0.77, 0.315, 0.14, 0.09, 0.025);
    cyl(keyMat, 0.20, 0.84, 0.33, 0.105, 0.075, 'z', 24);
    cyl(metalMat, 0.20, 0.84, 0.365, 0.075, 0.02, 'z', 20);
  } else {
    // Siemens BOP / ABB 6-key + navigation pad
    const btnCoords = [
      [-0.22, 0.91, keyMat], [0, 0.91, keyMat], [0.22, 0.91, keyMat],
      [-0.22, 0.77, greenBtn], [0, 0.77, redBtn], [0.22, 0.77, keyMat],
    ];
    for (const [bx, by, bm] of btnCoords) {
      box(bm, bx, by, 0.315, 0.15, 0.09, 0.026);
    }
  }

  // Lower louvered air vents + power terminal block (L1/L2/L3 U/V/W)
  for (let i = 0; i < 5; i++) {
    box(darkMat, 0, 0.56 - i * 0.052, 0.282, 0.66, 0.022, 0.02);
  }
  addScrewTerminals(root, matFn, 0, 0.22, 0.26, 6, 0.56, 0x18222c);
  addStatusLed(root, 0.34, 1.54, 0.30, 0.032);
  return root;
}

// ---------------------------------------------------------------------------
// 2. Electrical Energy Meter (96x96 DIN Panel Mount)
// ---------------------------------------------------------------------------
function buildEnergyMeter3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box } = makeBuilder(root);

  const bodyMat = matFn('body', spec.bodyHex, 0.32, 0.42);
  const bezelMat = matFn('bezel', spec.panelHex, 0.3, 0.4);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const keyMat = matFn('softkey', spec.formFactor === 'meter-siemens-pac' ? 0xcbd5e1 : 0x334155, 0.35, 0.4);
  const standMat = matFn('stand', 0x2a3642, 0.6, 0.42);

  addBaseSkid(root, matFn, spec.accentHex, 1.35, 1.0);

  // Pedestal mounting column
  box(standMat, 0, 0.36, -0.06, 0.34, 0.62, 0.28);

  // Rear 96x96 DIN measurement module + CT/VT/Modbus terminals
  box(bodyMat, 0, 1.08, -0.14, 0.96, 0.96, 0.46, 'part_casing');
  addScrewTerminals(root, matFn, 0, 0.72, -0.37, 8, 0.72, 0x1b6e4b);

  // Protruding square panel-mount front bezel
  box(bezelMat, 0, 1.08, 0.14, 1.16, 1.16, 0.12);
  box(accentMat, 0, 1.56, 0.205, 1.08, 0.14, 0.02);

  const isSiemens = spec.formFactor === 'meter-siemens-pac';
  createFaceplatePlane(root, {
    width: 1.04,
    height: 0.86,
    x: 0,
    y: 1.18,
    z: 0.218,
    canvasW: 512,
    canvasH: 424,
    emissive: true,
    draw(ctx, W, H, liveVal) {
      // Brand + model top banner
      ctx.fillStyle = spec.accentHex || '#009999';
      ctx.fillRect(0, 0, W, 84);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 44px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(String(spec.shortBrand || spec.brand || 'METER').toUpperCase(), 22, 58, 250);
      ctx.font = '700 32px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 14), W - 22, 56, 220);

      // Multi-line backlit LCD screen
      ctx.fillStyle = '#0d151c';
      ctx.fillRect(14, 102, W - 28, 304);
      ctx.fillStyle = isSiemens ? '#8ec5d6' : '#17382b';
      ctx.fillRect(26, 114, W - 52, 280);

      const ink = isSiemens ? '#0b222c' : '#86efac';
      const sub = isSiemens ? '#1a4254' : '#4ade80';
      const kwStr = Number.isFinite(Number(liveVal)) ? Number(liveVal).toFixed(1) : '12.4';

      ctx.fillStyle = ink;
      ctx.font = '800 44px monospace';
      ctx.textAlign = 'left';
      ctx.fillText('UL1   230.4 V', 44, 174);
      ctx.fillText('IL1    18.2 A', 44, 234);
      ctx.fillText(`Ptot  ${kwStr.padStart(5, ' ')} kW`, 44, 294);
      ctx.fillStyle = sub;
      ctx.fillRect(42, 314, W - 84, 3);
      ctx.font = '700 32px monospace';
      ctx.fillText('kWh 04829.6   PF 0.98', 44, 366);
    },
  });

  // 4 physical bottom function buttons F1-F4
  for (let i = 0; i < 4; i++) {
    box(keyMat, -0.36 + i * 0.24, 0.64, 0.218, 0.16, 0.11, 0.036);
  }

  addStatusLed(root, 0.44, 0.64, 0.22, 0.032);
  return root;
}

// ---------------------------------------------------------------------------
// 3. Servo System (Siemens SINAMICS V90 Drive + Rotating SIMOTICS Servo Motor)
// ---------------------------------------------------------------------------
function buildServoSystem3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box, cyl } = makeBuilder(root);

  const bodyMat = matFn('body', spec.bodyHex, 0.34, 0.4);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const sinkMat = matFn('heatsink', 0x62707a, 0.84, 0.3);
  const motorMat = matFn('motor_body', 0x1c242c, 0.55, 0.36);
  const flangeMat = matFn('motor_flange', 0xc5cfd4, 0.86, 0.22);
  const shaftMat = matFn('motor_shaft', 0xe2e8ec, 0.9, 0.18);
  const orangeMat = matFn('hv_orange', 0xc2410c, 0.25, 0.45);
  const cableGreen = matFn('cable_green', 0x16a34a, 0.2, 0.5);

  addBaseSkid(root, matFn, spec.accentHex, 1.95, 1.15);

  // Left: Slim booksize SINAMICS V90 Servo Drive
  box(sinkMat, -0.52, 0.94, -0.20, 0.46, 1.56, 0.22);
  for (let i = -3; i <= 3; i++) {
    box(sinkMat, -0.52 + i * 0.068, 0.94, -0.33, 0.018, 1.52, 0.12);
  }
  box(bodyMat, -0.52, 0.94, 0.08, 0.52, 1.62, 0.40, 'part_casing');
  box(accentMat, -0.52, 1.64, 0.285, 0.50, 0.18, 0.02);
  box(orangeMat, -0.52, 0.32, 0.285, 0.40, 0.22, 0.04);

  createFaceplatePlane(root, {
    width: 0.46,
    height: 0.92,
    x: -0.52,
    y: 1.24,
    z: 0.298,
    canvasW: 320,
    canvasH: 640,
    emissive: true,
    draw(ctx, W, H, liveVal) {
      ctx.fillStyle = spec.accentHex || '#009999';
      ctx.fillRect(0, 0, W, 118);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 46px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SIEMENS', W / 2, 76);

      ctx.fillStyle = '#131d26';
      ctx.fillRect(0, 118, W, 86);
      ctx.fillStyle = '#99f6e4';
      ctx.font = '700 32px monospace';
      ctx.fillText(String(spec.shortModel || 'SINAMICS V90').slice(0, 14), W / 2, 174);

      ctx.fillStyle = '#071214';
      ctx.fillRect(22, 226, W - 44, 112);
      ctx.fillStyle = '#34d399';
      ctx.font = '800 60px monospace';
      const rpm = Number.isFinite(Number(liveVal)) ? Math.round(Number(liveVal)) : 1500;
      ctx.fillText(`r ${rpm}`, W / 2, 304);

      ctx.fillStyle = '#1f2d38';
      ctx.fillRect(22, 368, W - 44, 240);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 28px monospace';
      ctx.fillText('CN1  ·  CN2', W / 2, 430);
      ctx.fillText('MODBUS RTU', W / 2, 510);
      ctx.fillText('200-400V AC', W / 2, 570);
    },
  });

  // Right: SIMOTICS Flange-Mount Industrial Servo Motor + Rotating Shaft (part_rotor)
  box(motorMat, 0.44, 0.56, 0.0, 0.62, 0.62, 0.72);
  // Top power & encoder aviation connectors
  cyl(flangeMat, 0.34, 0.96, -0.10, 0.068, 0.18, 'y', 16);
  cyl(flangeMat, 0.54, 0.96, -0.10, 0.058, 0.16, 'y', 16);
  // Machined aluminium front mounting flange
  box(flangeMat, 0.44, 0.56, 0.40, 0.70, 0.70, 0.07);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      cyl(motorMat, 0.44 + sx * 0.27, 0.56 + sy * 0.27, 0.44, 0.032, 0.03, 'z', 8);
    }
  }
  // Rotating Servo Shaft & Keyed Coupling (rotates around Z axis in QA & Live mode!)
  const rotor = new THREE.Group();
  rotor.name = 'part_rotor';
  rotor.userData.spinAxis = 'z';
  rotor.position.set(0.44, 0.56, 0.48);
  const rb = makeBuilder(rotor);
  rb.cyl(flangeMat, 0, 0, 0.04, 0.21, 0.08, 'z', 24);
  rb.cyl(shaftMat, 0, 0, 0.16, 0.075, 0.26, 'z', 20);
  rb.box(orangeMat, 0, 0.08, 0.20, 0.035, 0.045, 0.14); // visible keyway marker so rotation is super clear!
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    rb.box(motorMat, Math.cos(a) * 0.13, Math.sin(a) * 0.13, 0.085, 0.045, 0.045, 0.02);
  }
  root.add(rotor);

  // Connecting power & encoder conduits
  cyl(orangeMat, -0.05, 0.34, -0.10, 0.028, 0.48, 'x', 12);
  cyl(cableGreen, -0.05, 0.48, -0.10, 0.022, 0.48, 'x', 12);
  addStatusLed(root, -0.34, 1.56, 0.30, 0.032);
  return root;
}

// ---------------------------------------------------------------------------
// 4. EtherCAT Servo Drive + Coupled AC Servo Motor (FLEXEM FV3 / FV5, WECON VD3E)
// ---------------------------------------------------------------------------
function buildServoDrive3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box, cyl } = makeBuilder(root);

  const bodyMat = matFn('body', spec.bodyHex, 0.34, 0.4);
  const panelMat = matFn('panel', spec.panelHex, 0.3, 0.42);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const sinkMat = matFn('heatsink', 0x6f7d88, 0.84, 0.28);
  const motorMat = matFn('motor_body', 0x1c242c, 0.55, 0.36);
  const flangeMat = matFn('motor_flange', 0xc5cfd4, 0.86, 0.22);
  const shaftMat = matFn('motor_shaft', 0xe2e8ec, 0.9, 0.18);
  const orangeMat = matFn('hv_orange', 0xc2410c, 0.25, 0.45);
  const cableGreen = matFn('cable_green', 0x16a34a, 0.2, 0.5);
  const metalMat = matFn('metal', 0xc4cdd4, 0.85, 0.25);

  addBaseSkid(root, matFn, spec.accentHex, 1.98, 1.18);

  // Left: Tall slim deep booksize EtherCAT Servo Drive
  box(sinkMat, -0.52, 0.98, -0.24, 0.52, 1.66, 0.24);
  for (let i = -3; i <= 3; i++) {
    box(sinkMat, -0.52 + i * 0.072, 0.98, -0.39, 0.018, 1.62, 0.13);
  }
  box(bodyMat, -0.52, 0.98, 0.08, 0.58, 1.72, 0.46, 'part_casing');
  box(panelMat, -0.52, 0.98, 0.315, 0.52, 1.64, 0.03);
  box(accentMat, -0.52, 1.71, 0.335, 0.52, 0.17, 0.02);

  createFaceplatePlane(root, {
    width: 0.48,
    height: 0.68,
    x: -0.52,
    y: 1.44,
    z: 0.348,
    canvasW: 384,
    canvasH: 520,
    emissive: true,
    draw(ctx, W, H, liveVal) {
      ctx.fillStyle = spec.accentHex || '#0369a1';
      ctx.fillRect(0, 0, W, 118);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 54px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(spec.shortBrand || spec.brand || 'SERVO').toUpperCase(), W / 2, 78, W - 28);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 118, W, 92);
      ctx.fillStyle = '#38bdf8';
      ctx.font = '700 32px monospace';
      ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 16), W / 2, 176, W - 24);

      // 5-digit red 7-segment display (live CiA-402 speed/position readout)
      ctx.fillStyle = '#090c10';
      ctx.fillRect(24, 232, W - 48, 146);
      ctx.fillStyle = '#ef4444';
      ctx.font = '800 76px monospace';
      const txt = Number.isFinite(Number(liveVal)) ? String(Math.round(Number(liveVal))).padStart(4, ' ') : 'rdy 0';
      ctx.fillText(txt, W / 2, 330);

      ctx.fillStyle = '#38bdf8';
      ctx.font = '800 30px monospace';
      ctx.fillText('EtherCAT · CoE', W / 2, 464);
    },
  });

  // 4 tactile setup pushbuttons
  for (let i = 0; i < 4; i++) {
    cyl(metalMat, -0.69 + i * 0.112, 1.02, 0.345, 0.026, 0.024, 'z', 14);
  }

  // Dual stacked RJ45 EtherCAT IN / OUT ports + CN1/CN2 encoder connectors
  addRj45Port(root, matFn, -0.65, 0.85, 0.34);
  addRj45Port(root, matFn, -0.65, 0.71, 0.34);
  box(metalMat, -0.39, 0.85, 0.34, 0.15, 0.095, 0.04);
  box(metalMat, -0.39, 0.71, 0.34, 0.15, 0.095, 0.04);

  // Orange high-voltage L1/L2/UVW power terminal block
  box(orangeMat, -0.52, 0.36, 0.335, 0.44, 0.28, 0.055);
  addScrewTerminals(root, matFn, -0.52, 0.36, 0.34, 5, 0.32, 0xc2410c);

  // Right: Coupled Flange-Mount AC Servo Motor + Rotating Shaft (part_rotor)
  box(motorMat, 0.45, 0.56, 0.0, 0.62, 0.62, 0.72);
  // Top power & encoder aviation connectors
  cyl(flangeMat, 0.35, 0.96, -0.10, 0.068, 0.18, 'y', 16);
  cyl(flangeMat, 0.55, 0.96, -0.10, 0.058, 0.16, 'y', 16);
  // Machined aluminium front mounting flange + 4 corner mounting bolts
  box(flangeMat, 0.45, 0.56, 0.40, 0.70, 0.70, 0.07);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      cyl(motorMat, 0.45 + sx * 0.27, 0.56 + sy * 0.27, 0.44, 0.032, 0.03, 'z', 8);
    }
  }
  // Rotating Servo Shaft & Keyed Coupling (rotates around Z axis in QA & Design Studio Live mode!)
  const rotor = new THREE.Group();
  rotor.name = 'part_rotor';
  rotor.userData.spinAxis = 'z';
  rotor.position.set(0.45, 0.56, 0.48);
  const rb = makeBuilder(rotor);
  rb.cyl(flangeMat, 0, 0, 0.04, 0.21, 0.08, 'z', 24);
  rb.cyl(shaftMat, 0, 0, 0.16, 0.075, 0.26, 'z', 20);
  rb.box(orangeMat, 0, 0.08, 0.20, 0.035, 0.045, 0.14); // keyed shaft indicator
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    rb.box(motorMat, Math.cos(a) * 0.13, Math.sin(a) * 0.13, 0.085, 0.045, 0.045, 0.02);
  }
  root.add(rotor);

  // Connecting UVW motor power & CN2 encoder feedback conduits between drive and motor
  cyl(orangeMat, -0.04, 0.34, -0.08, 0.028, 0.46, 'x', 12);
  cyl(cableGreen, -0.04, 0.50, -0.08, 0.022, 0.46, 'x', 12);
  addStatusLed(root, -0.32, 1.64, 0.35, 0.030);
  return root;
}

// ---------------------------------------------------------------------------
// 5. Industrial Touchscreen HMI Panel
// ---------------------------------------------------------------------------
function buildHmi3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box } = makeBuilder(root);

  const bodyMat = matFn('body', spec.bodyHex, 0.3, 0.42);
  const bezelMat = matFn('bezel', spec.panelHex, 0.32, 0.38);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const standMat = matFn('stand', 0x26323e, 0.62, 0.42);
  const compact = /8043|4\.3/i.test(spec.model || '');
  const pw = compact ? 1.48 : 1.76;
  const ph = compact ? 1.04 : 1.18;

  addBaseSkid(root, matFn, spec.accentHex, pw + 0.18, 0.95);

  // Industrial pedestal stand holding panel upright
  box(standMat, 0, 0.38, -0.12, 0.44, 0.64, 0.18);

  // Rear electronics enclosure + COM/Ethernet ports
  box(bodyMat, 0, 1.02, -0.14, pw * 0.84, ph * 0.80, 0.24, 'part_casing');
  addRj45Port(root, matFn, -0.35, 0.72, -0.26);
  addScrewTerminals(root, matFn, 0.24, 0.72, -0.26, 5, 0.36, 0x15803d);

  // Flush front bezel with rounded framing feel
  box(bezelMat, 0, 1.02, 0.03, pw, ph, 0.10);
  box(accentMat, -pw * 0.28, 1.02 + ph * 0.41, 0.085, pw * 0.36, 0.10, 0.014);

  // Crisp full-panel SCADA touchscreen + brand/model bezel canvas
  createFaceplatePlane(root, {
    width: pw - 0.08,
    height: ph - 0.08,
    x: 0,
    y: 1.02,
    z: 0.092,
    canvasW: 768,
    canvasH: 512,
    emissive: true,
    draw(ctx, W, H, liveVal) {
      // Outer bezel fill
      ctx.fillStyle = spec.panelHex || '#2b3642';
      ctx.fillRect(0, 0, W, H);

      // Brand pill top-left + model top-right
      ctx.fillStyle = spec.accentHex || '#0088ce';
      ctx.fillRect(24, 16, 230, 48);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 30px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(spec.shortBrand || spec.brand || 'HMI').toUpperCase(), 139, 50, 210);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 28px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 18), W - 28, 50, 340);

      // Recessed dark-navy SCADA runtime display
      const sx = 28;
      const sy = 76;
      const sw = W - 56;
      const sh = H - 122;
      ctx.fillStyle = '#071422';
      ctx.fillRect(sx, sy, sw, sh);

      // Runtime header bar
      ctx.fillStyle = '#0f2d47';
      ctx.fillRect(sx, sy, sw, 46);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '700 24px monospace';
      ctx.textAlign = 'left';
      ctx.fillText('SCADA HMI RUNTIME', sx + 18, sy + 31);
      ctx.fillStyle = '#4ade80';
      ctx.textAlign = 'right';
      ctx.fillText('ONLINE', sx + sw - 18, sy + 31);

      // Trend panel left
      ctx.fillStyle = '#0b1e30';
      ctx.fillRect(sx + 18, sy + 64, sw * 0.54, sh - 132);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 5;
      ctx.beginPath();
      const pts = [0.72, 0.50, 0.56, 0.34, 0.42, 0.24, 0.31];
      pts.forEach((p, idx) => {
        const px = sx + 34 + (idx / (pts.length - 1)) * (sw * 0.54 - 32);
        const py = sy + 64 + p * (sh - 132);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // KPI readout & bar gauges right
      const rx = sx + sw * 0.59;
      const rw = sw * 0.38;
      ctx.fillStyle = '#0b1e30';
      ctx.fillRect(rx, sy + 64, rw, sh - 132);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 44px monospace';
      ctx.textAlign = 'center';
      const valText = Number.isFinite(Number(liveVal)) ? Number(liveVal).toFixed(1) : '78.4';
      ctx.fillText(valText, rx + rw / 2, sy + 132);

      const bars = [0.65, 0.85, 0.48, 0.74];
      const cols = ['#38bdf8', '#22c55e', '#f59e0b', '#38bdf8'];
      bars.forEach((b, i) => {
        const bh = b * 110;
        ctx.fillStyle = cols[i];
        ctx.fillRect(rx + 28 + i * ((rw - 56) / 4), sy + sh - 86 - bh, 26, bh);
      });

      // Bottom touch navigation bar
      const btnLabels = ['MAIN', 'TREND', 'ALARM', 'SETUP'];
      const bw = (sw - 60) / 4;
      btnLabels.forEach((lbl, i) => {
        const bx = sx + 18 + i * (bw + 8);
        ctx.fillStyle = '#153a57';
        ctx.fillRect(bx, sy + sh - 52, bw, 38);
        ctx.fillStyle = '#bae6fd';
        ctx.font = '700 20px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, bx + bw / 2, sy + sh - 26);
      });

      // Bottom bezel protocol footer
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 20px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`TOUCH PANEL · ${(spec.protocols?.[0] || 'MODBUS_RTU').replace(/_/g, ' ')}`, 28, H - 14);
    },
  });

  addStatusLed(root, pw * 0.43, 1.02 - ph * 0.44, 0.092, 0.028);
  return root;
}

// ---------------------------------------------------------------------------
// 6. Industrial PLC (7 Authentic Hardware Form Factors)
// ---------------------------------------------------------------------------
function buildPlc3D(spec) {
  const root = new THREE.Group();
  const matFn = makeMatFactory();
  const { box, cyl } = makeBuilder(root);

  const form = spec.formFactor || 'plc-brick';
  const bodyMat = matFn('body', spec.bodyHex, 0.28, 0.42);
  const panelMat = matFn('panel', spec.panelHex, 0.26, 0.44);
  const accentMat = matFn('accent', spec.accentHex, 0.35, 0.35);
  const darkMat = matFn('dark', 0x161f28, 0.25, 0.5);
  const greenLed = matFn('io_led_g', 0x22c55e, 0.1, 0.2, { emissive: 0x22c55e, emissiveIntensity: 0.65 });
  const offLed = matFn('io_led_off', 0x293542, 0.2, 0.5);
  const isLight = /^#[cdefr]/i.test(spec.bodyHex || '');

  addBaseSkid(root, matFn, spec.accentHex, 1.85, 1.0);
  if (form !== 'plc-allinone') {
    addDinRailBackplane(root, matFn, 1.72, 0.92, -0.26);
  }

  if (form === 'plc-s7-1500' || form === 'plc-rack-oled') {
    // Tall modular rack PLC (Siemens S7-1500 / KEYENCE KV-8000) + side I/O slice
    box(bodyMat, -0.24, 1.02, 0.02, 0.92, 1.56, 0.48, 'part_casing');
    box(panelMat, -0.24, 1.02, 0.27, 0.86, 1.48, 0.03);
    box(accentMat, -0.24, 1.68, 0.29, 0.86, 0.18, 0.02);

    // Side I/O expansion slice
    const sliceMat = matFn('io_slice', 0x26313b, 0.3, 0.44);
    box(sliceMat, 0.48, 1.02, 0.02, 0.46, 1.56, 0.46);
    box(accentMat, 0.48, 1.68, 0.26, 0.42, 0.12, 0.02);
    for (let i = 0; i < 6; i++) {
      box(i % 3 === 1 ? offLed : greenLed, 0.34 + i * 0.055, 1.44, 0.26, 0.03, 0.024, 0.015);
    }
    addScrewTerminals(root, matFn, 0.48, 0.38, 0.24, 4, 0.30, 0x18232d);

    // Front OLED/LCD status display + Brand/Model canvas
    createFaceplatePlane(root, {
      width: 0.82,
      height: 1.02,
      x: -0.24,
      y: 1.24,
      z: 0.296,
      canvasW: 448,
      canvasH: 560,
      emissive: true,
      draw(ctx, W, H, liveVal) {
        ctx.fillStyle = spec.accentHex || '#009999';
        ctx.fillRect(0, 0, W, 108);
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 50px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(spec.shortBrand || spec.brand || 'PLC').toUpperCase(), W / 2, 72, W - 24);

        ctx.fillStyle = '#111a22';
        ctx.fillRect(0, 108, W, 76);
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 32px monospace';
        ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 18), W / 2, 158, W - 20);

        // Front LCD/OLED module screen
        ctx.fillStyle = '#071522';
        ctx.fillRect(28, 206, W - 56, 232);
        ctx.fillStyle = form === 'plc-s7-1500' ? '#009999' : '#dc2626';
        ctx.fillRect(28, 206, W - 56, 48);
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 28px monospace';
        ctx.fillText(form === 'plc-s7-1500' ? 'SIMATIC CPU' : 'KV-8000 OLED', W / 2, 240);

        ctx.fillStyle = '#4ade80';
        ctx.font = '800 44px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('RUN   OK', 52, 316);
        ctx.fillStyle = '#7dd3fc';
        ctx.font = '700 30px monospace';
        const valStr = Number.isFinite(Number(liveVal)) ? `PV: ${Number(liveVal).toFixed(1)}` : 'SCAN 0.4ms';
        ctx.fillText(valStr, 52, 376);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '700 24px monospace';
        ctx.fillText((spec.protocols?.[0] || 'ETHERNET').replace(/_/g, ' '), 52, 420);
      },
    });

    // Dual RJ45 Ethernet/PROFINET ports at bottom
    addRj45Port(root, matFn, -0.42, 0.44, 0.28);
    addRj45Port(root, matFn, -0.22, 0.44, 0.28);
    addStatusLed(root, 0.08, 1.68, 0.30, 0.032);
  } else if (form === 'plc-slim') {
    // Slim Vertical Modular DIN-Rail PLC + Side Expansion Slice
    box(bodyMat, -0.20, 0.98, 0.02, 0.72, 1.48, 0.46, 'part_casing');
    box(panelMat, -0.20, 0.98, 0.26, 0.66, 1.40, 0.03);
    box(accentMat, -0.20, 1.60, 0.28, 0.66, 0.16, 0.02);

    // Side slim I/O slice
    box(bodyMat, 0.40, 0.98, 0.02, 0.42, 1.48, 0.44);
    box(accentMat, 0.40, 1.60, 0.25, 0.38, 0.12, 0.02);
    for (let i = 0; i < 8; i++) {
      box(i % 2 === 0 ? greenLed : offLed, 0.34, 1.40 - i * 0.095, 0.25, 0.04, 0.03, 0.015);
    }
    addScrewTerminals(root, matFn, 0.40, 0.36, 0.24, 4, 0.28, 0x166534);

    createFaceplatePlane(root, {
      width: 0.62,
      height: 0.78,
      x: -0.20,
      y: 1.24,
      z: 0.286,
      canvasW: 384,
      canvasH: 480,
      draw(ctx, W, H) {
        ctx.fillStyle = spec.accentHex || '#0088ce';
        ctx.fillRect(0, 0, W, 114);
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 50px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(spec.shortBrand || spec.brand || 'PLC').toUpperCase(), W / 2, 76, W - 20);

        ctx.fillStyle = '#131d26';
        ctx.fillRect(0, 114, W, 86);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 32px monospace';
        ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 16), W / 2, 170, W - 18);

        ctx.fillStyle = '#19242f';
        ctx.fillRect(18, 222, W - 36, 230);
        ctx.fillStyle = '#4ade80';
        ctx.font = '800 30px monospace';
        ctx.fillText('● PWR   ● RUN', W / 2, 286);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 26px monospace';
        ctx.fillText('IN  0..7 · OUT 0..7', W / 2, 356);
        ctx.fillText((spec.protocols?.[0] || 'MODBUS').replace(/_/g, ' '), W / 2, 418);
      },
    });

    // Vertical I/O LEDs + Mini-DIN COM port + bottom terminals
    for (let i = 0; i < 6; i++) {
      box(i % 3 !== 1 ? greenLed : offLed, -0.40, 0.76 - i * 0.055, 0.28, 0.04, 0.025, 0.014);
    }
    cyl(darkMat, -0.04, 0.64, 0.28, 0.068, 0.03, 'z', 16);
    addScrewTerminals(root, matFn, -0.20, 0.36, 0.25, 6, 0.50, 0x166534);
    addStatusLed(root, 0.04, 1.60, 0.295, 0.030);
  } else if (form === 'plc-allinone') {
    // Coolmay EX3S PLC+HMI All-in-One: flush touchscreen + bottom green pluggable PLC terminals
    box(bodyMat, 0, 1.02, 0.0, 1.56, 1.06, 0.28, 'part_casing');
    box(accentMat, 0, 1.46, 0.145, 1.46, 0.12, 0.016);
    addScrewTerminals(root, matFn, 0, 0.42, 0.06, 12, 1.32, 0x15803d);

    createFaceplatePlane(root, {
      width: 1.46,
      height: 0.96,
      x: 0,
      y: 1.02,
      z: 0.155,
      canvasW: 640,
      canvasH: 420,
      emissive: true,
      draw(ctx, W, H, liveVal) {
        ctx.fillStyle = spec.accentHex || '#0284c7';
        ctx.fillRect(0, 0, W, 74);
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 38px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(String(spec.shortBrand || 'COOLMAY').toUpperCase(), 22, 50);
        ctx.font = '700 24px monospace';
        ctx.textAlign = 'right';
        ctx.fillText('PLC + HMI ALL-IN-ONE', W - 22, 48);

        ctx.fillStyle = '#091c2e';
        ctx.fillRect(18, 90, W - 36, H - 110);
        ctx.fillStyle = '#7dd3fc';
        ctx.font = '800 36px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(spec.shortModel || 'EX3S-8043H'), W / 2, 168);
        ctx.fillStyle = '#4ade80';
        ctx.font = '700 34px monospace';
        const val = Number.isFinite(Number(liveVal)) ? `PV = ${Number(liveVal).toFixed(1)}` : '24MT · 4AD · TC';
        ctx.fillText(val, W / 2, 242);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '700 24px monospace';
        ctx.fillText('MODBUS RTU · RUN', W / 2, 316);
      },
    });
    addStatusLed(root, 0.62, 0.62, 0.16, 0.030);
  } else {
    // Classic Industrial Brick PLC (Siemens S7-1200/S7-200 SMART, Allen-Bradley MicroLogix 1400,
    // Mitsubishi FX5U, OMRON CP1L, Delta DVP-EX2/14ES, WECON LX3V, Kinco AK840M/K615S)
    box(bodyMat, 0, 0.94, 0.02, 1.56, 1.24, 0.46, 'part_casing');
    box(panelMat, 0, 0.94, 0.258, 1.48, 1.16, 0.03);
    box(accentMat, 0, 1.32, 0.28, 1.46, 0.16, 0.018);

    // Top & bottom pluggable screw terminal blocks
    const termColor = isLight ? 0x1b6e4b : 0x1a2632;
    addScrewTerminals(root, matFn, 0, 1.47, 0.24, 12, 1.34, termColor);
    addScrewTerminals(root, matFn, 0, 0.41, 0.24, 12, 1.34, termColor);

    const hasLcd = form === 'plc-lcd-brick';
    createFaceplatePlane(root, {
      width: 1.44,
      height: 0.76,
      x: 0,
      y: 0.98,
      z: 0.288,
      canvasW: 640,
      canvasH: 340,
      emissive: hasLcd,
      draw(ctx, W, H, liveVal) {
        // Brand bar
        ctx.fillStyle = spec.accentHex || '#009999';
        ctx.fillRect(0, 0, W, 86);
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 44px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(String(spec.shortBrand || spec.brand || 'PLC').toUpperCase(), 24, 58, 410);
        ctx.font = '800 30px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(form === 'plc-s7-1200' ? 'SIMATIC' : 'PLC', W - 24, 56);

        // Model strip
        ctx.fillStyle = '#111a22';
        ctx.fillRect(0, 86, W, 68);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 32px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(spec.shortModel || spec.model || '').slice(0, 24), W / 2, 132, W - 32);

        if (hasLcd) {
          // MicroLogix 1400 monochrome backlit LCD
          ctx.fillStyle = '#16202a';
          ctx.fillRect(0, 154, W, 186);
          ctx.fillStyle = '#8cc2d4';
          ctx.fillRect(26, 174, 330, 140);
          ctx.fillStyle = '#0d2633';
          ctx.font = '800 30px monospace';
          ctx.textAlign = 'left';
          ctx.fillText('RUN  REMOTE', 44, 224);
          ctx.font = '700 26px monospace';
          const v = Number.isFinite(Number(liveVal)) ? `PV: ${Number(liveVal).toFixed(1)}` : 'ETH/IP · DNP3';
          ctx.fillText(v, 44, 282);
        } else {
          // Industrial status panel + I/O legend
          ctx.fillStyle = '#17222c';
          ctx.fillRect(0, 154, W, 186);
          ctx.fillStyle = '#4ade80';
          ctx.font = '800 26px monospace';
          ctx.textAlign = 'left';
          ctx.fillText('● PWR   ● RUN', 28, 212);
          ctx.fillStyle = '#94a3b8';
          ctx.font = '700 24px monospace';
          ctx.fillText('IN  0 1 2 3 4 5 6 7', 28, 266);
          ctx.fillText('OUT 0 1 2 3 4 5 6 7', 28, 310);
          ctx.textAlign = 'right';
          ctx.fillStyle = '#7dd3fc';
          ctx.fillText((spec.protocols?.[0] || 'MODBUS').replace(/_/g, ' '), W - 26, 212);
        }
      },
    });

    // Physical glowing I/O LEDs + RJ45 Ethernet/PROFINET port
    for (let i = 0; i < 8; i++) {
      box(i % 3 !== 2 ? greenLed : offLed, -0.34 + i * 0.08, 0.56, 0.285, 0.04, 0.025, 0.014);
    }
    addRj45Port(root, matFn, 0.54, 0.68, 0.285);
    addStatusLed(root, -0.62, 0.72, 0.295, 0.032);
  }

  return root;
}

/**
 * Build a brand-authentic 3D PBR procedural equipment group for a Control & Automation component.
 *
 * @param {object} spec
 * @returns {THREE.Group}
 */
export function createAutomationEquipment3D(spec) {
  const kind = String(spec?.kind || '').toLowerCase();
  let model;
  switch (kind) {
    case 'vfd':
      model = buildVfd3D(spec);
      break;
    case 'energymeter':
      model = buildEnergyMeter3D(spec);
      break;
    case 'servo':
      model = buildServoSystem3D(spec);
      break;
    case 'servodrive':
      model = buildServoDrive3D(spec);
      break;
    case 'hmi':
      model = buildHmi3D(spec);
      break;
    case 'plc':
    default:
      model = buildPlc3D(spec);
      break;
  }

  // Wire live telemetry readout updates to any canvas faceplate in this model
  const readouts = [];
  model.traverse((obj) => {
    if (typeof obj.userData?.setReading === 'function') {
      readouts.push(obj.userData.setReading);
    }
    if (obj.isMesh && !obj.material?.map) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  if (readouts.length > 0) {
    let lastVal;
    model.userData.showReading = (value) => {
      if (lastVal === value) return;
      lastVal = value;
      for (const fn of readouts) fn(value);
    };
  }

  model.name = spec.label || `${spec.brand || ''} ${spec.model || ''}`.trim() || kind;
  model.userData.equipmentLabel = true;
  return model;
}
