// Pure Three.js Industrial Factory Campus Platform Builder.
// Renders a unified solid concrete diorama ground slab, paved safety walkways,
// raised sector plinths with realistic archetype structures, overhead steel
// pipe-rack bridges, and flush architectural floor plaques.
// Zero DB, zero DOM dependency (CanvasTexture features gracefully no-op in Node).

import * as THREE from 'three';
import { workshop, finish } from './plant-models.js';

const DEFAULT_MAIN_SLAB = Object.freeze({
  x: 0,
  z: 0,
  width: 65,
  depth: 37,
  topY: 0.08,
  thickness: 0.26,
  jointStep: 5,
});

const ARCHETYPE_ACCENTS = Object.freeze({
  'water-etp': '#0963a0',
  'thermal-canopy': '#b64031',
  'dyeing-curb': '#28867d',
  'rolling-mill': '#e89820',
  'dispatch-gantry': '#3d5261',
  'hvac-pad': '#2d8c9a',
  'substation-fence': '#d97706',
  'solar-yard': '#16a34a',
});

const DEFAULT_PIPES = Object.freeze([
  { finish: 'blue', radius: 0.085, label: 'Process Water' },
  { finish: 'red', radius: 0.075, label: 'Steam Header' },
  { finish: 'amber', radius: 0.068, label: '415V Power Bus' },
]);

function normalizeRect(spec, fallback = {}) {
  if (!spec || typeof spec !== 'object') {
    return {
      x: fallback.x ?? 0,
      z: fallback.z ?? 0,
      width: fallback.width ?? 10,
      depth: fallback.depth ?? 10,
    };
  }
  if (Number.isFinite(spec.minX) && Number.isFinite(spec.maxX) &&
      Number.isFinite(spec.minZ) && Number.isFinite(spec.maxZ)) {
    return {
      x: (spec.minX + spec.maxX) * 0.5,
      z: (spec.minZ + spec.maxZ) * 0.5,
      width: Math.abs(spec.maxX - spec.minX),
      depth: Math.abs(spec.maxZ - spec.minZ),
    };
  }
  const cx = Array.isArray(spec.center) ? spec.center[0] : (spec.x ?? spec.cx ?? fallback.x ?? 0);
  const cz = Array.isArray(spec.center) ? spec.center[1] : (spec.z ?? spec.cz ?? fallback.z ?? 0);
  const w = Array.isArray(spec.size) ? spec.size[0] : (spec.width ?? spec.w ?? fallback.width ?? 10);
  const d = Array.isArray(spec.size) ? spec.size[1] : (spec.depth ?? spec.d ?? fallback.depth ?? 10);
  return {
    x: Number(cx) || 0,
    z: Number(cz) || 0,
    width: Math.max(0.2, Number(w) || 0.2),
    depth: Math.max(0.2, Number(d) || 0.2),
  };
}

function normalizeArchetype(zone) {
  const raw = String(
    zone?.archetype ?? zone?.style ?? zone?.structure ?? zone?.type ?? zone?.kind ?? ''
  ).trim().toLowerCase();
  if (raw in ARCHETYPE_ACCENTS) return raw;
  if (raw.includes('water') || raw.includes('etp')) return 'water-etp';
  if (raw.includes('thermal') || raw.includes('boiler') || raw.includes('canopy')) return 'thermal-canopy';
  if (raw.includes('dye') || raw.includes('chem') || raw.includes('curb')) return 'dyeing-curb';
  if (raw.includes('roll') || raw.includes('mill')) return 'rolling-mill';
  if (raw.includes('dispatch') || raw.includes('gantry') || raw.includes('pack')) return 'dispatch-gantry';
  if (raw.includes('hvac') || raw.includes('chiller') || raw.includes('ahu')) return 'hvac-pad';
  if (raw.includes('solar') || raw.includes('pv')) return 'solar-yard';
  if (raw.includes('substation') || raw.includes('power') || raw.includes('fence')) return 'substation-fence';
  return '';
}

function toHexString(color, fallback = '#0963a0') {
  if (typeof color === 'number' && Number.isFinite(color)) {
    return '#' + (color & 0xffffff).toString(16).padStart(6, '0');
  }
  if (typeof color === 'string') {
    const trimmed = color.trim();
    if (finish[trimmed]) {
      return '#' + (finish[trimmed][0] & 0xffffff).toString(16).padStart(6, '0');
    }
    if (/^#?[0-9a-f]{6}$/i.test(trimmed)) {
      return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    }
  }
  return fallback;
}

function toColorInt(color, fallback = 0x0963a0) {
  if (typeof color === 'number' && Number.isFinite(color)) return color & 0xffffff;
  if (typeof color === 'string') {
    const trimmed = color.trim();
    if (finish[trimmed]) return finish[trimmed][0];
    const clean = trimmed.replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(clean)) return parseInt(clean, 16);
  }
  return fallback;
}

function createArchitecturalPalette(isLight, tracker) {
  const customMats = new Map();

  function makeMat(key, opts) {
    if (customMats.has(key)) return customMats.get(key);
    const m = new THREE.MeshStandardMaterial(opts);
    m.name = key;
    customMats.set(key, m);
    tracker.materials.add(m);
    return m;
  }

  const slabDeck = makeMat('campus_slab_deck', {
    color: isLight ? 0xe4e9ef : 0x1b232e,
    roughness: 0.86,
    metalness: 0.06,
  });

  const slabCurb = makeMat('campus_slab_curb', {
    color: isLight ? 0xb4bec9 : 0x0f151e,
    roughness: 0.82,
    metalness: 0.08,
  });

  const slabFooting = makeMat('campus_slab_footing', {
    color: isLight ? 0x9aa6b4 : 0x0b1017,
    roughness: 0.86,
    metalness: 0.08,
  });

  const expansionJoint = makeMat('campus_expansion_joint', {
    color: isLight ? 0xcad3dd : 0x121821,
    roughness: 0.95,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const walkwayDeck = makeMat('campus_walkway_deck', {
    color: isLight ? 0xd2dae3 : 0x25303f,
    roughness: 0.88,
    metalness: 0.04,
  });

  const walkwayDash = makeMat('campus_walkway_dash', {
    color: isLight ? 0xf8fafc : 0xcbd5e1,
    roughness: 0.72,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const walkwayStripe = makeMat('campus_walkway_stripe', {
    color: isLight ? 0xeab308 : 0xf59e0b,
    roughness: 0.56,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const plinthDeck = makeMat('campus_plinth_deck', {
    color: isLight ? 0xedf1f5 : 0x222c38,
    roughness: 0.84,
    metalness: 0.05,
  });

  const plinthCurb = makeMat('campus_plinth_curb', {
    color: isLight ? 0x9aa6b4 : 0x334155,
    roughness: 0.78,
    metalness: 0.10,
  });

  const plinthSubYard = makeMat('campus_substation_yard', {
    color: isLight ? 0xe0e6ed : 0x1d2632,
    roughness: 0.90,
    metalness: 0.04,
  });

  const bundCurb = makeMat('campus_bund_curb', {
    color: isLight ? 0x8f9ba8 : 0x2c3846,
    roughness: 0.84,
    metalness: 0.08,
  });

  const plaqueFrame = makeMat('campus_plaque_frame', {
    color: isLight ? 0x334155 : 0x1e293b,
    roughness: 0.55,
    metalness: 0.35,
  });

  function accentMat(hexColor) {
    const hexInt = toColorInt(hexColor, 0x0963a0);
    return makeMat(`campus_accent_${hexInt.toString(16)}`, {
      color: hexInt,
      roughness: 0.52,
      metalness: 0.16,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
  }

  let fenceMeshMat = null;
  function getFenceMeshMaterial() {
    if (fenceMeshMat) return fenceMeshMat;
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, 128, 128);
        ctx.lineWidth = 4;
        ctx.strokeStyle = isLight ? 'rgba(62, 77, 94, 0.92)' : 'rgba(148, 163, 184, 0.88)';
        ctx.beginPath();
        // Tileable diamond chain-link diagonals
        ctx.moveTo(0, 0); ctx.lineTo(128, 128);
        ctx.moveTo(-64, 64); ctx.lineTo(64, 192);
        ctx.moveTo(64, -64); ctx.lineTo(192, 64);
        ctx.moveTo(128, 0); ctx.lineTo(0, 128);
        ctx.moveTo(64, -64); ctx.lineTo(-64, 64);
        ctx.moveTo(192, 64); ctx.lineTo(64, 192);
        ctx.stroke();

        // Crisp galvanized metallic highlight along wire centers
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = isLight ? 'rgba(203, 213, 225, 0.65)' : 'rgba(226, 232, 240, 0.45)';
        ctx.beginPath();
        ctx.moveTo(0, 0); ctx.lineTo(128, 128);
        ctx.moveTo(128, 0); ctx.lineTo(0, 128);
        ctx.stroke();

        const tex = new THREE.CanvasTexture(canvas);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tracker.textures.add(tex);

        fenceMeshMat = makeMat('campus_fence_wire_mesh', {
          map: tex,
          transparent: true,
          alphaTest: 0.18,
          side: THREE.DoubleSide,
          roughness: 0.48,
          metalness: 0.62,
        });
        return fenceMeshMat;
      }
    }

    // Headless Node fallback without DOM
    fenceMeshMat = makeMat('campus_fence_wire_mesh_fallback', {
      color: isLight ? 0x64748b : 0x94a3b8,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      roughness: 0.5,
      metalness: 0.55,
    });
    return fenceMeshMat;
  }

  return {
    isLight,
    slabDeck,
    slabCurb,
    slabFooting,
    expansionJoint,
    walkwayDeck,
    walkwayDash,
    walkwayStripe,
    plinthDeck,
    plinthCurb,
    plinthSubYard,
    bundCurb,
    plaqueFrame,
    accentMat,
    getFenceMeshMaterial,
    makeMat,
  };
}

function setShadow(mesh, cast, receive) {
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  return mesh;
}

function makeHelpers(group, w) {
  const floorBox = (m, x, y, z, bw, bh, bd) =>
    setShadow(w.box(m, x, y, z, bw, bh, bd), false, true);
  const plinthBox = (m, x, y, z, bw, bh, bd) =>
    setShadow(w.box(m, x, y, z, bw, bh, bd), true, true);
  const structBox = (m, x, y, z, bw, bh, bd) =>
    setShadow(w.box(m, x, y, z, bw, bh, bd), true, true);
  const structRod = (m, x, y, z, r, len, axis = 'y', n = 16, top = r) =>
    setShadow(w.rod(m, x, y, z, r, len, axis, n, top), true, true);
  const structLink = (m, a, b, r, n = 10) =>
    setShadow(w.link(m, a, b, r, n), true, true);
  const structBall = (m, x, y, z, r) =>
    setShadow(w.ball(m, x, y, z, r), true, true);
  return { floorBox, plinthBox, structBox, structRod, structLink, structBall, group };
}

/**
 * a) One Unified Solid Main Concrete Ground Floor Slab
 */
function buildMainSlab(root, rawSlab, pal, w) {
  const g = new THREE.Group();
  g.name = 'campus_main_slab';
  root.add(g);

  const localW = workshop(g);
  const { floorBox, plinthBox } = makeHelpers(g, {
    box: (m, x, y, z, bw, bh, bd) => localW.box(typeof m === 'object' ? m : w.mat(m), x, y, z, bw, bh, bd),
  });

  const rect = normalizeRect(rawSlab, DEFAULT_MAIN_SLAB);
  const topY = Number.isFinite(rawSlab?.topY) ? rawSlab.topY : DEFAULT_MAIN_SLAB.topY;
  const thickness = Math.max(0.08, Number(rawSlab?.thickness ?? DEFAULT_MAIN_SLAB.thickness));
  const jointStep = Math.max(2, Number(rawSlab?.jointStep ?? DEFAULT_MAIN_SLAB.jointStep));

  const { x, z, width, depth } = rect;
  const bottomY = topY - thickness;

  // Main unified architectural concrete slab
  const deck = floorBox(pal.slabDeck, x, topY - thickness * 0.5, z, width, thickness, depth);
  deck.name = 'main_concrete_deck';

  // Beveled / stepped darker perimeter foundation curb framing the slab like an architectural diorama
  const curbW = 0.24;
  const curbH = thickness * 0.88;
  const curbY = bottomY + curbH * 0.5 + (thickness - curbH) * 0.55;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;

  plinthBox(pal.slabCurb, x, curbY, z - halfD - curbW * 0.5, width + curbW * 2, curbH, curbW);
  plinthBox(pal.slabCurb, x, curbY, z + halfD + curbW * 0.5, width + curbW * 2, curbH, curbW);
  plinthBox(pal.slabCurb, x - halfW - curbW * 0.5, curbY, z, curbW, curbH, depth);
  plinthBox(pal.slabCurb, x + halfW + curbW * 0.5, curbY, z, curbW, curbH, depth);

  // Lower wider foundation footing plinth skirt
  const footH = Math.min(0.11, thickness * 0.45);
  plinthBox(
    pal.slabFooting,
    x,
    bottomY + footH * 0.5 - 0.015,
    z,
    width + curbW * 2 + 0.24,
    footH,
    depth + curbW * 2 + 0.24
  );

  // Subtle top bevel trim around slab edge
  const rimW = 0.09;
  const rimY = topY + 0.001;
  floorBox(pal.slabCurb, x, rimY, z - halfD + rimW * 0.5, width, 0.004, rimW);
  floorBox(pal.slabCurb, x, rimY, z + halfD - rimW * 0.5, width, 0.004, rimW);
  floorBox(pal.slabCurb, x - halfW + rimW * 0.5, rimY, z, rimW, 0.004, depth - rimW * 2);
  floorBox(pal.slabCurb, x + halfW - rimW * 0.5, rimY, z, rimW, 0.004, depth - rimW * 2);

  // Subtle recessed concrete expansion-joint seams every ~5m (matte seams, NOT wireframe)
  const seamW = 0.026;
  const seamH = 0.003;
  const seamY = topY + 0.0015;
  const xMin = x - halfW;
  const xMax = x + halfW;
  const zMin = z - halfD;
  const zMax = z + halfD;

  const firstX = Math.ceil((xMin + 0.8) / jointStep) * jointStep;
  for (let gx = firstX; gx < xMax - 0.8; gx += jointStep) {
    floorBox(pal.expansionJoint, gx, seamY, z, seamW, seamH, depth - 0.22);
  }
  const firstZ = Math.ceil((zMin + 0.8) / jointStep) * jointStep;
  for (let gz = firstZ; gz < zMax - 0.8; gz += jointStep) {
    floorBox(pal.expansionJoint, x, seamY, gz, width - 0.22, seamH, seamW);
  }

  return { x, z, width, depth, topY, thickness };
}

/**
 * b) Paved Walkways with Safety Yellow/White Edge Stripes
 */
function buildWalkways(root, walkways, slabTopY, pal, w) {
  if (!Array.isArray(walkways) || walkways.length === 0) return;
  const g = new THREE.Group();
  g.name = 'campus_walkways';
  root.add(g);

  const localW = workshop(g);
  const floorBox = (m, x, y, z, bw, bh, bd) =>
    setShadow(localW.box(typeof m === 'object' ? m : w.mat(m), x, y, z, bw, bh, bd), false, true);

  const walkLift = 0.008;
  const walkThick = 0.016;
  const walkCenterY = slabTopY + walkLift - walkThick * 0.5;
  const walkTopY = slabTopY + walkLift;

  for (let idx = 0; idx < walkways.length; idx++) {
    const spec = walkways[idx];
    const rect = normalizeRect(spec, { width: 3.0, depth: 3.0 });
    const { x, z, width, depth } = rect;
    const isHorizontal = spec.orientation
      ? spec.orientation === 'x' || spec.orientation === 'horizontal'
      : width >= depth;

    // Slight layer micro-offset for perpendicular crossings to avoid z-fighting
    const layerEps = (idx % 2) * 0.0008;

    const slab = floorBox(
      pal.walkwayDeck,
      x,
      walkCenterY + layerEps,
      z,
      width,
      walkThick,
      depth
    );
    slab.name = `walkway_${spec.id || idx}`;

    if (spec.stripes === false) continue;

    const stripeY = walkTopY + 0.002 + layerEps;
    const stripeW = 0.085;
    const edgeInset = 0.11;

    if (isHorizontal) {
      // Long edges along North & South
      for (const side of [-1, 1]) {
        const sz = z + side * (depth * 0.5 - edgeInset);
        floorBox(pal.walkwayStripe, x, stripeY, sz, width - 0.12, 0.003, stripeW);
      }
      // Crisp dashed white pedestrian centerline if walkway is wide enough
      if (depth >= 1.8) {
        const dashLen = 1.15;
        const step = 2.45;
        for (let dx = -width * 0.5 + 1.1; dx < width * 0.5 - 1.1; dx += step) {
          floorBox(pal.walkwayDash, x + dx, stripeY + 0.0005, z, dashLen, 0.003, 0.065);
        }
      }
    } else {
      // Long edges along West & East
      for (const side of [-1, 1]) {
        const sx = x + side * (width * 0.5 - edgeInset);
        floorBox(pal.walkwayStripe, sx, stripeY, z, stripeW, 0.003, depth - 0.12);
      }
      if (width >= 1.8) {
        const dashLen = 1.15;
        const step = 2.45;
        for (let dz = -depth * 0.5 + 1.1; dz < depth * 0.5 - 1.1; dz += step) {
          floorBox(pal.walkwayDash, x, stripeY + 0.0005, z + dz, 0.065, 0.003, dashLen);
        }
      }
    }
  }
}

/**
 * Reusable Galvanized Steel Industrial Safety Handrail Run
 */
function buildSafetyRailingRun(h, x1, z1, x2, z2, baseY, opts = {}) {
  const height = opts.height ?? 1.05;
  const postSpacing = opts.postSpacing ?? 2.2;
  const postFinish = opts.postFinish ?? 'zinc';
  const railFinish = opts.railFinish ?? 'steel';
  const toeFinish = opts.toeFinish ?? 'amber';
  const includeToeKick = opts.toeKick !== false;

  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.3) return;

  const count = Math.max(2, Math.ceil(len / postSpacing) + 1);
  const mx = (x1 + x2) * 0.5;
  const mz = (z1 + z2) * 0.5;
  const angle = Math.atan2(-dz, dx);

  // Posts + bolted steel baseplates
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    h.structRod(postFinish, px, baseY + height * 0.5, pz, 0.024, height, 'y', 10);
    h.structBox('iron', px, baseY + 0.012, pz, 0.11, 0.024, 0.11);
  }

  // Top rail and mid rail
  for (const ry of [height - 0.02, height * 0.52]) {
    const rail = h.structRod(railFinish, mx, baseY + ry, mz, 0.022, len + 0.04, 'x', 10);
    rail.rotation.y = angle;
  }

  // Toe-kick curb plate
  if (includeToeKick) {
    const toe = h.structBox(toeFinish, mx, baseY + 0.06, mz, len, 0.11, 0.024);
    toe.rotation.y = angle;
  }
}

/**
 * e) Architectural Zone Floor Plaque (flush flat nameplate on front-left corner)
 */
function buildZonePlaque(group, zone, topY, accentHex, pal, tracker) {
  const plaqueW = Math.min(4.6, Math.max(2.0, zone.width - 0.8));
  const plaqueD = 0.72;
  const px = zone.x - zone.width * 0.5 + 0.30 + plaqueW * 0.5;
  const pz = zone.z + zone.depth * 0.5 - 0.24 - plaqueD * 0.5;

  // Ultra-thin dark slate flush frame plate (always rendered cleanly)
  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(plaqueW + 0.06, 0.005, plaqueD + 0.06),
    pal.plaqueFrame
  );
  frame.position.set(px, topY + 0.0028, pz);
  setShadow(frame, false, true);
  frame.name = `plaque_frame_${zone.id || 'zone'}`;
  group.add(frame);

  // Gracefully skip CanvasTexture in headless Node environments
  if (typeof document === 'undefined') return;

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const bg = pal.isLight ? '#1e293b' : '#0f172a';
  const border = pal.isLight ? '#475569' : '#334155';
  const fg = '#f8fafc';
  const subFg = '#94a3b8';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 160);

  // Subtle hairline frame
  ctx.strokeStyle = border;
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 1016, 152);

  // Left accent bar
  ctx.fillStyle = accentHex;
  ctx.fillRect(10, 10, 26, 140);

  // Corner mounting rivets
  ctx.fillStyle = '#64748b';
  for (const [rx, ry] of [[54, 24], [1000, 24], [54, 136], [1000, 136]]) {
    ctx.beginPath();
    ctx.arc(rx, ry, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Primary plaque text
  let text = zone.plaque || zone.plaqueText || '';
  if (!text) {
    const idPart = zone.id ? String(zone.id).trim() : '';
    const namePart = String(zone.label || zone.name || zone.title || '').trim();
    if (idPart && namePart && !namePart.toUpperCase().startsWith(idPart.toUpperCase())) {
      text = `${idPart} · ${namePart}`;
    } else {
      text = namePart || idPart || 'INDUSTRIAL SECTOR';
    }
  }
  text = text.toUpperCase();

  ctx.fillStyle = fg;
  ctx.font = '700 54px "Segoe UI", "Inter", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, 64, zone.subtitle ? 64 : 82, 910);

  if (zone.subtitle) {
    ctx.fillStyle = subFg;
    ctx.font = '600 28px "Consolas", "Segoe UI", monospace';
    ctx.fillText(String(zone.subtitle).toUpperCase(), 64, 118, 910);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  tracker.textures.add(texture);

  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.62,
    metalness: 0.14,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  mat.name = `plaque_mat_${zone.id || 'zone'}`;
  tracker.materials.add(mat);

  const plate = new THREE.Mesh(new THREE.PlaneGeometry(plaqueW, plaqueD), mat);
  plate.rotation.x = -Math.PI * 0.5;
  plate.position.set(px, topY + 0.0062, pz);
  setShadow(plate, false, true);
  plate.name = `plaque_${zone.id || 'zone'}`;
  group.add(plate);
}

/**
 * Sector Archetype 1: 'water-etp'
 * Galvanized steel perimeter safety railings (West, North, East) + yellow pump-skid sub-beams.
 */
function buildWaterEtpStructure(h, zone, topY) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const inset = 0.14;
  const xW = zone.x - halfW + inset;
  const xE = zone.x + halfW - inset;
  const zN = zone.z - halfD + inset;
  const zS = zone.z + halfD - inset;

  // Perimeter safety railings along West, North, and East outer edges
  buildSafetyRailingRun(h, xW, zS - 0.6, xW, zN, topY, { height: 1.05, postSpacing: 2.2 });
  buildSafetyRailingRun(h, xW, zN, xE, zN, topY, { height: 1.05, postSpacing: 2.2 });
  buildSafetyRailingRun(h, xE, zN, xE, zS - 0.6, topY, { height: 1.05, postSpacing: 2.2 });

  // Yellow structural steel pump-skid sub-beams along the front pump bay
  const skidLen = Math.max(2.6, zone.width * 0.64);
  const skidCx = zone.x + zone.width * 0.06;
  const skidCz = zone.z + halfD * 0.32;
  const skidD = Math.min(2.1, Math.max(1.2, zone.depth * 0.24));

  for (const s of [-1, 1]) {
    const rz = skidCz + s * skidD * 0.5;
    h.structBox('amber', skidCx, topY + 0.055, rz, skidLen, 0.11, 0.11);
    h.structBox('gold', skidCx, topY + 0.118, rz, skidLen + 0.02, 0.018, 0.13);
  }
  const crossCount = Math.max(3, Math.floor(skidLen / 1.8) + 1);
  for (let i = 0; i < crossCount; i++) {
    const t = i / (crossCount - 1);
    const bx = skidCx - skidLen * 0.5 + 0.14 + t * (skidLen - 0.28);
    h.structBox('amber', bx, topY + 0.05, skidCz, 0.09, 0.10, skidD + 0.12);
    for (const s of [-1, 1]) {
      h.structBox('steel', bx, topY + 0.012, skidCz + s * (skidD * 0.5 + 0.09), 0.18, 0.024, 0.16);
    }
  }
}

/**
 * Sector Archetype 2: 'thermal-canopy'
 * Yellow boiler-skid frame beams + open corrugated steel canopy spanning rear half + rear/side handrails.
 */
function buildThermalCanopyStructure(group, h, zone, topY, w) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const xMin = zone.x - halfW;
  const xMax = zone.x + halfW;
  const zMin = zone.z - halfD;
  const zMax = zone.z + halfD;

  // Rear & side safety handrails (leaving front South walkway open)
  const railInset = 0.14;
  buildSafetyRailingRun(h, xMin + railInset, zMin + railInset, xMax - railInset, zMin + railInset, topY, {
    height: 1.05,
    postSpacing: 2.2,
  });
  buildSafetyRailingRun(h, xMin + railInset, zMax - 1.1, xMin + railInset, zMin + railInset, topY, {
    height: 1.05,
    postSpacing: 2.2,
  });
  buildSafetyRailingRun(h, xMax - railInset, zMin + railInset, xMax - railInset, zMax - 1.1, topY, {
    height: 1.05,
    postSpacing: 2.2,
  });

  // Yellow structural steel boiler-skid frame beams (inspired by plant-oil.js)
  const skidW = Math.max(3.2, zone.width - 1.8);
  const skidD = Math.min(3.0, Math.max(1.6, zone.depth * 0.34));
  const skidZ = zMin + 0.65 + skidD * 0.5;
  for (const s of [-1, 1]) {
    const rz = skidZ + s * skidD * 0.5;
    h.structBox('amber', zone.x, topY + 0.065, rz, skidW, 0.13, 0.12);
    h.structBox('gold', zone.x, topY + 0.138, rz, skidW + 0.02, 0.02, 0.14);
  }
  const crossN = Math.max(4, Math.floor(skidW / 1.9) + 1);
  for (let i = 0; i < crossN; i++) {
    const t = i / (crossN - 1);
    const bx = zone.x - skidW * 0.5 + 0.16 + t * (skidW - 0.32);
    h.structBox('amber', bx, topY + 0.06, skidZ, 0.095, 0.12, skidD + 0.14);
    for (const s of [-1, 1]) {
      h.structBox('steel', bx, topY + 0.014, skidZ + s * (skidD * 0.5 + 0.10), 0.22, 0.026, 0.18);
    }
  }

  // Open industrial steel canopy / corrugated roof shelter spanning rear half of the zone
  const canopyW = Math.max(3.6, zone.width - 0.7);
  const canopyBackZ = zMin + 0.42;
  const canopyFrontZ = zone.z + Math.min(0.25, zone.depth * 0.04);
  const canopyD = Math.max(2.6, canopyFrontZ - canopyBackZ);
  const canopyCenterZ = (canopyBackZ + canopyFrontZ) * 0.5;

  const backH = 4.32;
  const frontH = 4.66;
  const midH = (backH + frontH) * 0.5;
  const slopeAngle = Math.atan2(frontH - backH, canopyD); // front higher than rear

  const bayCount = Math.max(2, Math.round(canopyW / 4.6));
  const colCount = bayCount + 1;

  for (let i = 0; i < colCount; i++) {
    const t = i / (colCount - 1);
    const cx = zone.x - canopyW * 0.5 + t * canopyW;

    // Rear H-column & Front H-column
    for (const [cz, ch, dir] of [[canopyBackZ, backH, 1], [canopyFrontZ, frontH, -1]]) {
      // H-column web & flanges
      h.structBox('iron', cx, topY + ch * 0.5, cz, 0.14, ch, 0.20);
      for (const f of [-1, 1]) {
        h.structBox('zinc', cx + f * 0.08, topY + ch * 0.5, cz, 0.026, ch, 0.22);
      }
      // Bolted steel baseplate
      h.structBox('zinc', cx, topY + 0.04, cz, 0.42, 0.08, 0.42);
      for (const sx of [-0.14, 0.14]) {
        for (const sz of [-0.14, 0.14]) {
          h.structRod('steel', cx + sx, topY + 0.095, cz + sz, 0.02, 0.04, 'y', 6);
        }
      }
      // Diagonal knee brace
      h.structLink(
        'iron',
        [cx, topY + ch - 0.85, cz],
        [cx, topY + ch - 0.08, cz + dir * 0.82],
        0.048,
        8
      );
    }

    // Sloped roof rafter beam connecting rear & front columns
    const rafterLen = Math.hypot(canopyD + 0.75, frontH - backH);
    const rafter = h.structBox('iron', cx, topY + midH - 0.08, canopyCenterZ, 0.14, 0.20, rafterLen);
    rafter.rotation.x = -slopeAngle;
  }

  // Longitudinal eave header beams (rear & front)
  h.structBox('iron', zone.x, topY + backH - 0.12, canopyBackZ, canopyW + 0.4, 0.22, 0.16);
  h.structBox('iron', zone.x, topY + frontH - 0.12, canopyFrontZ, canopyW + 0.4, 0.24, 0.16);
  // Subtle safety yellow clearance trim strip on front fascia
  h.structBox('amber', zone.x, topY + frontH - 0.21, canopyFrontZ + 0.09, canopyW + 0.36, 0.055, 0.025);

  // Sloped corrugated roof assembly (sub-group tilted to exact roof pitch)
  const roofGroup = new THREE.Group();
  roofGroup.position.set(zone.x, topY + midH + 0.06, canopyCenterZ);
  roofGroup.rotation.x = -slopeAngle;
  group.add(roofGroup);

  const roofSlopeD = Math.hypot(canopyD + 0.9, frontH - backH);
  const roofW = canopyW + 0.7;
  const rw = workshop(roofGroup);
  const rBox = (key, rx, ry, rz, bw, bh, bd) =>
    setShadow(rw.box(w.mat(key), rx, ry, rz, bw, bh, bd), true, true);

  // Steel roof purlins under the roof deck
  const purlinCount = 4;
  for (let p = 0; p < purlinCount; p++) {
    const pz = -roofSlopeD * 0.42 + (p / (purlinCount - 1)) * (roofSlopeD * 0.84);
    rBox('zinc', 0, -0.055, pz, roofW - 0.12, 0.085, 0.07);
  }

  // Main corrugated canopy roof deck
  rBox('canopy', 0, 0.015, 0, roofW, 0.05, roofSlopeD);

  // Standing-seam corrugation ribs
  const ribSpacing = 0.52;
  const ribCount = Math.max(6, Math.floor(roofW / ribSpacing));
  for (let r = 0; r <= ribCount; r++) {
    const rx = -roofW * 0.5 + 0.08 + (r / ribCount) * (roofW - 0.16);
    rBox('white', rx, 0.052, 0, 0.038, 0.036, roofSlopeD + 0.02);
  }
}

/**
 * Sector Archetype 3: 'dyeing-curb'
 * Raised chemical containment perimeter curb (0.12m high concrete lip + safety yellow top bevel)
 * + steel pipe-support stanchions along the walkway edge.
 */
function buildDyeingCurbStructure(h, zone, topY, pal) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const curbH = 0.12;
  const curbW = 0.18;
  const bevelH = 0.026;
  const xMin = zone.x - halfW + curbW * 0.5 + 0.04;
  const xMax = zone.x + halfW - curbW * 0.5 - 0.04;
  const zMin = zone.z - halfD + curbW * 0.5 + 0.04;
  const zMax = zone.z + halfD - curbW * 0.5 - 0.04;

  const spanX = xMax - xMin + curbW;
  const spanZ = zMax - zMin + curbW;

  const addBundSegment = (cx, cz, sw, sd) => {
    h.plinthBox(pal.bundCurb, cx, topY + curbH * 0.5, cz, sw, curbH, sd);
    h.plinthBox(
      'amber',
      cx,
      topY + curbH + bevelH * 0.5,
      cz,
      Math.max(0.08, sw - 0.03),
      bevelH,
      Math.max(0.08, sd - 0.03)
    );
  };

  // North, West, East continuous containment curbs
  addBundSegment(zone.x, zMin, spanX, curbW);
  addBundSegment(xMin, zone.z, curbW, spanZ - curbW * 2);
  addBundSegment(xMax, zone.z, curbW, spanZ - curbW * 2);

  // South front curb with a clean 2.6m drum/maintenance access break
  const gateW = Math.min(2.6, Math.max(1.4, zone.width * 0.22));
  const segLen = (spanX - gateW) * 0.5;
  if (segLen > 0.4) {
    addBundSegment(xMin - curbW * 0.5 + segLen * 0.5, zMax, segLen, curbW);
    addBundSegment(xMax + curbW * 0.5 - segLen * 0.5, zMax, segLen, curbW);
  }
  // Low sloped threshold ramp bar across the chemical entry break
  h.floorBox('gold', zone.x, topY + 0.015, zMax, gateW, 0.03, 0.22);

  // Recessed drainage trench grate strip inside front bund
  const drainW = Math.max(2.0, zone.width - 1.4);
  h.floorBox('iron', zone.x, topY + 0.004, zMax - 0.42, drainW, 0.008, 0.26);
  const grateN = Math.max(8, Math.floor(drainW / 0.35));
  for (let i = 0; i <= grateN; i++) {
    const gx = zone.x - drainW * 0.5 + (i / grateN) * drainW;
    h.floorBox('dark', gx, topY + 0.009, zMax - 0.42, 0.035, 0.004, 0.22);
  }

  // Clean open-sightline containment deck (no standing walkway pipe stanchions)
}

/**
 * Sector Archetype 4: 'rolling-mill'
 * Raised mill floor deck + safety yellow industrial bollards along front/side walkways
 * + bolted steel floor guide rails.
 */
function buildRollingMillStructure(h, zone, topY) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const xMin = zone.x - halfW;
  const xMax = zone.x + halfW;
  const zMin = zone.z - halfD;
  const zMax = zone.z + halfD;

  // Heavy steel perimeter deck edge angle trim
  h.floorBox('iron', zone.x, topY + 0.008, zMax - 0.05, zone.width - 0.08, 0.016, 0.09);
  h.floorBox('iron', zone.x, topY + 0.008, zMin + 0.05, zone.width - 0.08, 0.016, 0.09);
  h.floorBox('iron', xMin + 0.05, topY + 0.008, zone.z, 0.09, 0.016, zone.depth - 0.24);
  h.floorBox('iron', xMax - 0.05, topY + 0.008, zone.z, 0.09, 0.016, zone.depth - 0.24);

  const addBollard = (bx, bz) => {
    const bh = 0.85;
    h.structBox('dark', bx, topY + 0.018, bz, 0.26, 0.036, 0.26);
    h.structRod('amber', bx, topY + bh * 0.5 + 0.02, bz, 0.082, bh - 0.04, 'y', 14);
    h.structRod('dark', bx, topY + bh - 0.16, bz, 0.085, 0.08, 'y', 14);
    h.structBall('gold', bx, topY + bh, bz, 0.082).scale.y = 0.55;
  };

  // Bollards along front (+Z) walkway edge
  const inset = 0.26;
  const frontSpacing = 2.4;
  const frontCount = Math.max(3, Math.floor((zone.width - 0.8) / frontSpacing) + 1);
  for (let i = 0; i < frontCount; i++) {
    const t = i / (frontCount - 1);
    const bx = xMin + 0.42 + t * (zone.width - 0.84);
    addBollard(bx, zMax - inset);
  }

  // Bollards along West (-X) and East (+X) side walkway edges
  const sideCount = Math.max(2, Math.floor((zone.depth - 2.2) / 2.6));
  for (let i = 1; i <= sideCount; i++) {
    const bz = zMax - inset - i * ((zone.depth - 1.2) / (sideCount + 1));
    addBollard(xMin + inset, bz);
    addBollard(xMax - inset, bz);
  }

  // Parallel bolted steel floor guide rails along mill length
  const railLen = Math.max(3.0, zone.width - 2.2);
  const railGauge = Math.min(2.6, Math.max(1.4, zone.depth * 0.28));
  for (const s of [-1, 1]) {
    const rz = zone.z + s * railGauge * 0.5;
    h.structBox('iron', zone.x, topY + 0.022, rz, railLen, 0.044, 0.085);
    h.structBox('steel', zone.x, topY + 0.048, rz, railLen, 0.014, 0.055);
  }
  const tieCount = Math.max(4, Math.floor(railLen / 1.8) + 1);
  for (let i = 0; i < tieCount; i++) {
    const t = i / (tieCount - 1);
    const tx = zone.x - railLen * 0.5 + 0.25 + t * (railLen - 0.5);
    h.floorBox('zinc', tx, topY + 0.008, zone.z, 0.12, 0.016, railGauge + 0.26);
  }
}

/**
 * Sector Archetype 5: 'dispatch-gantry'
 * Raised dispatch deck + perimeter steel safety guardrails (East & South)
 * + tall industrial steel gantry runway portal frames (height: 4.6m) + yellow overhead bridge beam.
 */
function buildDispatchGantryStructure(h, zone, topY) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const xMin = zone.x - halfW;
  const xMax = zone.x + halfW;
  const zMin = zone.z - halfD;
  const zMax = zone.z + halfD;

  // Perimeter steel safety guardrails along East (+X) and South (+Z) edges
  const railInset = 0.14;
  buildSafetyRailingRun(h, xMax - railInset, zMin + 0.8, xMax - railInset, zMax - railInset, topY, {
    height: 1.05,
    postSpacing: 2.2,
  });
  buildSafetyRailingRun(h, xMin + 0.9, zMax - railInset, xMax - railInset, zMax - railInset, topY, {
    height: 1.05,
    postSpacing: 2.2,
  });

  // Tall industrial steel gantry runway portal frames (height: 4.6m)
  const gantryH = 4.6;
  const runwayY = topY + gantryH - 0.22;
  const runwayLen = Math.max(4.0, zone.width - 0.9);
  const zNorth = zMin + 0.52;
  const zSouth = zMax - 0.52;
  const spanZ = Math.max(2.4, zSouth - zNorth);
  const frameCount = Math.max(3, Math.round(runwayLen / 4.8) + 1);

  for (let i = 0; i < frameCount; i++) {
    const t = i / (frameCount - 1);
    const cx = zone.x - runwayLen * 0.5 + t * runwayLen;

    for (const [cz, braceDir] of [[zNorth, 1], [zSouth, -1]]) {
      // Heavy H-column
      h.structBox('iron', cx, topY + gantryH * 0.5, cz, 0.18, gantryH, 0.22);
      for (const s of [-1, 1]) {
        h.structBox('zinc', cx + s * 0.10, topY + gantryH * 0.5, cz, 0.028, gantryH, 0.24);
      }
      // Bolted anchor baseplate
      h.structBox('zinc', cx, topY + 0.045, cz, 0.46, 0.09, 0.46);
      // Transverse & longitudinal knee braces
      h.structLink('iron', [cx, topY + gantryH - 1.05, cz], [cx, runwayY - 0.05, cz + braceDir * 0.78], 0.052, 8);
      if (i < frameCount - 1) {
        h.structLink('iron', [cx, topY + gantryH - 0.95, cz], [cx + 0.85, runwayY - 0.05, cz], 0.046, 8);
      }
      if (i > 0) {
        h.structLink('iron', [cx, topY + gantryH - 0.95, cz], [cx - 0.85, runwayY - 0.05, cz], 0.046, 8);
      }
    }

    // Portal top tie-beams at the two outer ends to brace the gantry frame
    if (i === 0 || i === frameCount - 1) {
      h.structBox('iron', cx, topY + gantryH + 0.04, zone.z, 0.16, 0.20, spanZ + 0.24);
    }
  }

  // Continuous horizontal crane runway girders + steel top rails along both sides
  for (const cz of [zNorth, zSouth]) {
    h.structBox('iron', zone.x, runwayY, cz, runwayLen + 0.4, 0.34, 0.18);
    h.structBox('zinc', zone.x, runwayY + 0.18, cz, runwayLen + 0.4, 0.03, 0.24);
    h.structBox('steel', zone.x, runwayY + 0.22, cz, runwayLen + 0.36, 0.055, 0.07);
    // End rail stops
    for (const s of [-1, 1]) {
      h.structBox('amber', zone.x + s * (runwayLen * 0.5 + 0.14), runwayY + 0.32, cz, 0.14, 0.22, 0.18);
    }
  }

  // Yellow overhead bridge crane cross-beam resting on the runway rails
  const bridgeX = zone.x - runwayLen * 0.14;
  const bridgeY = runwayY + 0.44;
  for (const cz of [zNorth, zSouth]) {
    // End-truck carriage on each runway rail
    h.structBox('dark', bridgeX, runwayY + 0.34, cz, 1.35, 0.22, 0.28);
    for (const wx of [-0.46, 0.46]) {
      h.structRod('steel', bridgeX + wx, runwayY + 0.27, cz, 0.095, 0.20, 'z', 14);
    }
  }
  // Twin safety-yellow box girders spanning across Z
  for (const gx of [-0.26, 0.26]) {
    h.structBox('amber', bridgeX + gx, bridgeY + 0.12, zone.z, 0.20, 0.36, spanZ + 0.34);
    h.structBox('gold', bridgeX + gx, bridgeY + 0.31, zone.z, 0.24, 0.032, spanZ + 0.34);
  }
  // Compact overhead hoist trolley carriage parked high (clear of all equipment below)
  const trolleyZ = zone.z - spanZ * 0.12;
  h.structBox('iron', bridgeX, bridgeY + 0.26, trolleyZ, 0.84, 0.24, 0.72);
  h.structRod('motor', bridgeX + 0.22, bridgeY + 0.28, trolleyZ, 0.14, 0.46, 'z', 14);
  h.structRod('steel', bridgeX, bridgeY - 0.16, trolleyZ, 0.018, 0.56, 'y', 8);
  h.structBox('amber', bridgeX, bridgeY - 0.50, trolleyZ, 0.22, 0.24, 0.16);
}

/**
 * Sector Archetype 6: 'hvac-pad'
 * Raised concrete equipment pad + acoustic steel louver screen along West edge + front handrail.
 */
function buildHvacPadStructure(h, zone, topY) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const xMin = zone.x - halfW;
  const xMax = zone.x + halfW;
  const zMin = zone.z - halfD;
  const zMax = zone.z + halfD;

  // Raised vibration-isolated inner concrete equipment pad
  const padW = Math.max(2.0, zone.width - 1.6);
  const padD = Math.max(1.8, zone.depth - 1.6);
  h.floorBox('seal', zone.x + 0.25, topY + 0.015, zone.z - 0.12, padW + 0.12, 0.03, padD + 0.12);
  h.plinthBox('concrete', zone.x + 0.25, topY + 0.055, zone.z - 0.12, padW, 0.06, padD);

  // Acoustic steel louver screen along the West (-X) edge
  const screenX = xMin + 0.20;
  const screenH = 2.35;
  const screenLen = Math.max(2.4, zone.depth - 0.9);
  const mullionCount = Math.max(3, Math.ceil(screenLen / 2.0) + 1);

  for (let i = 0; i < mullionCount; i++) {
    const t = i / (mullionCount - 1);
    const mz = zone.z - screenLen * 0.5 + t * screenLen;
    h.structBox('iron', screenX, topY + screenH * 0.5, mz, 0.11, screenH, 0.11);
    h.structBox('zinc', screenX, topY + 0.02, mz, 0.26, 0.04, 0.26);
    // Rear diagonal wind brace footing on inside of screen
    h.structLink('iron', [screenX + 0.04, topY + 0.95, mz], [screenX + 0.45, topY + 0.02, mz], 0.028, 6);
  }
  // Top & bottom channel headers
  h.structBox('iron', screenX, topY + screenH - 0.04, zone.z, 0.13, 0.09, screenLen + 0.12);
  h.structBox('iron', screenX, topY + 0.16, zone.z, 0.13, 0.08, screenLen + 0.12);

  // Tilted horizontal acoustic steel louver blades
  const bladeCount = 13;
  for (let b = 0; b < bladeCount; b++) {
    const by = topY + 0.28 + (b / (bladeCount - 1)) * (screenH - 0.44);
    const blade = h.structBox('canopy', screenX, by, zone.z, 0.14, 0.022, screenLen - 0.06);
    blade.rotation.z = 0.52;
  }

  // Front (+Z) steel safety handrail (leaving small 1.6m entry gap on East end)
  const railInset = 0.14;
  const railEndX = Math.max(xMin + 1.4, xMax - 1.65);
  buildSafetyRailingRun(h, xMin + 0.38, zMax - railInset, railEndX, zMax - railInset, topY, {
    height: 1.05,
    postSpacing: 2.1,
  });
}

/**
 * High-voltage warning sign mounted beside the substation gate.
 */
function buildHighVoltageSign(group, h, x, y, z, pal, tracker) {
  const signW = 0.58;
  const signH = 0.42;
  // Yellow steel backing sign plate
  h.structBox('amber', x, y, z, signW, signH, 0.024);

  if (typeof document === 'undefined') {
    // Headless Node fallback: crisp dark warning accent stripe
    h.structBox('dark', x, y, z - 0.015, signW * 0.72, 0.06, 0.008);
    return;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 0, 256, 192);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 240, 176);

  // Black danger triangle
  ctx.beginPath();
  ctx.moveTo(128, 24);
  ctx.lineTo(180, 108);
  ctx.lineTo(76, 108);
  ctx.closePath();
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  // Yellow lightning bolt inside triangle
  ctx.beginPath();
  ctx.moveTo(132, 42);
  ctx.lineTo(114, 76);
  ctx.lineTo(128, 76);
  ctx.lineTo(120, 100);
  ctx.lineTo(144, 68);
  ctx.lineTo(130, 68);
  ctx.closePath();
  ctx.fillStyle = '#facc15';
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.font = '900 26px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('HIGH VOLTAGE', 128, 144);
  ctx.font = '700 20px "Consolas", monospace';
  ctx.fillText('11kV / 415V', 128, 170);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tracker.textures.add(tex);

  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.5,
    metalness: 0.1,
  });
  mat.name = 'substation_hv_sign';
  tracker.materials.add(mat);

  // Outward face (-Z facing the North walkway)
  const face = new THREE.Mesh(new THREE.PlaneGeometry(signW - 0.03, signH - 0.03), mat);
  face.position.set(x, y, z - 0.015);
  face.rotation.y = Math.PI;
  setShadow(face, false, true);
  group.add(face);
}

/**
 * Sector Archetype 7: 'substation-fence'
 * Full industrial perimeter security fence (height: 1.85m) with wire-mesh panels,
 * clean 3.0m access gate opening on North walkway side, gate posts, open sliding gate, & HV sign.
 */
function buildSubstationFenceStructure(group, h, zone, topY, pal, tracker) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const inset = 0.16;
  const xW = zone.x - halfW + inset;
  const xE = zone.x + halfW - inset;
  const zN = zone.z - halfD + inset;
  const zS = zone.z + halfD - inset;

  const fenceH = 1.85;
  const postSpacing = 2.0;
  const fenceMeshMat = pal.getFenceMeshMaterial();

  // Inner compacted substation concrete yard pad
  h.floorBox(pal.plinthSubYard, zone.x, topY + 0.004, zone.z, zone.width - 0.55, 0.008, zone.depth - 0.55);

  function addFenceRun(x1, z1, x2, z2) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) return;

    const mx = (x1 + x2) * 0.5;
    const mz = (z1 + z2) * 0.5;
    const angle = Math.atan2(-dz, dx);
    const posts = Math.max(2, Math.ceil(len / postSpacing) + 1);

    for (let i = 0; i < posts; i++) {
      const t = i / (posts - 1);
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      h.structRod('zinc', px, topY + fenceH * 0.5, pz, 0.032, fenceH, 'y', 10);
      h.structBox('iron', px, topY + 0.016, pz, 0.13, 0.032, 0.13);
      h.structRod('dark', px, topY + fenceH + 0.018, pz, 0.038, 0.036, 'y', 10);
    }

    // Top, mid, and bottom steel rails
    for (const ry of [0.12, 0.94, fenceH - 0.04]) {
      const rail = h.structRod('steel', mx, topY + ry, mz, 0.02, len, 'x', 8);
      rail.rotation.y = angle;
    }

    // Semi-transparent wire-mesh fence panel with uniform world-space UV tiling
    const panelH = fenceH - 0.16;
    const panelGeo = new THREE.PlaneGeometry(len, panelH);
    const uv = panelGeo.attributes.uv;
    const repeatX = Math.max(1, len * 3.2);
    const repeatY = Math.max(1, panelH * 3.2);
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, uv.getX(k) * repeatX, uv.getY(k) * repeatY);
    }
    uv.needsUpdate = true;

    const panel = new THREE.Mesh(panelGeo, fenceMeshMat);
    panel.position.set(mx, topY + 0.12 + panelH * 0.5, mz);
    panel.rotation.y = angle;
    setShadow(panel, true, true);
    group.add(panel);
  }

  // South, West, and East continuous security fence walls
  addFenceRun(xW, zS, xE, zS);
  addFenceRun(xW, zN, xW, zS);
  addFenceRun(xE, zN, xE, zS);

  // North (-Z) fence wall split cleanly around a 3.0m access gate opening
  const fenceSpanX = xE - xW;
  const gateW = Math.min(3.0, Math.max(1.6, fenceSpanX - 1.6));
  const gateL = zone.x - gateW * 0.5;
  const gateR = zone.x + gateW * 0.5;

  addFenceRun(xW, zN, gateL, zN);
  addFenceRun(gateR, zN, xE, zN);

  // Heavy square gate posts flanking the 3.0m North walkway opening
  for (const gx of [gateL, gateR]) {
    h.structBox('iron', gx, topY + 0.99, zN, 0.11, 1.98, 0.11);
    h.structBox('zinc', gx, topY + 0.025, zN, 0.24, 0.05, 0.24);
    h.structBox('amber', gx, topY + 2.0, zN, 0.13, 0.06, 0.13);
  }

  // Sliding security gate frame neatly retracted open inside the North-East fence segment
  const slideW = Math.min(gateW * 0.94, Math.max(1.2, xE - gateR - 0.18));
  if (slideW > 1.0) {
    const sx = gateR + 0.12 + slideW * 0.5;
    const sz = zN + 0.14;
    const gh = fenceH - 0.08;
    // Perimeter steel gate frame
    h.structBox('iron', sx, topY + 0.14, sz, slideW, 0.055, 0.045);
    h.structBox('iron', sx, topY + gh, sz, slideW, 0.055, 0.045);
    h.structBox('iron', sx, topY + gh * 0.5 + 0.06, sz, slideW, 0.04, 0.04);
    for (const end of [-1, 1]) {
      h.structBox('iron', sx + end * (slideW * 0.5 - 0.025), topY + gh * 0.5 + 0.06, sz, 0.055, gh - 0.10, 0.045);
    }
    // Slide guide rail on ground
    h.floorBox('steel', zone.x + gateW * 0.25, topY + 0.012, sz, gateW + slideW * 0.6, 0.02, 0.05);
  }

  // Yellow high-voltage safety sign mounted beside the East gate post facing the North walkway
  const signX = Math.min(xE - 0.45, gateR + 0.55);
  buildHighVoltageSign(group, h, signX, topY + 1.32, zN - 0.045, pal, tracker);
}

/**
 * Sector Archetype 8: 'solar-yard'
 * Clean, low-profile outdoor Solar PV & Inverter yard (outside HV Substation fence):
 * low perimeter concrete curb (0.08m), recessed West/South gravel drainage apron,
 * flush galvanized ground DC combiner cable tray (West PV -> East Inverter),
 * low safety yellow wheel-stop curbs flanking the North service access path,
 * and a subtle green/white 'SOLAR PV · DC' ground strip near the East inverter pad.
 */
function buildSolarYardStructure(h, zone, topY, pal, tracker) {
  const halfW = zone.width * 0.5;
  const halfD = zone.depth * 0.5;
  const xMin = zone.x - halfW;
  const xMax = zone.x + halfW;
  const zMin = zone.z - halfD;
  const zMax = zone.z + halfD;

  // 1. Clean outdoor solar yard perimeter low concrete curb (0.08m high — NO tall HV fence)
  const curbH = 0.08;
  const curbBaseH = 0.066;
  const curbCapH = curbH - curbBaseH;
  const curbW = 0.14;
  const edgeInset = 0.04;
  const cxW = xMin + edgeInset + curbW * 0.5;
  const cxE = xMax - edgeInset - curbW * 0.5;
  const czN = zMin + edgeInset + curbW * 0.5;
  const czS = zMax - edgeInset - curbW * 0.5;
  const spanX = Math.max(0.4, (cxE - cxW) + curbW);
  const spanZ = Math.max(0.4, (czS - czN) + curbW);

  const addLowCurb = (cx, cz, sw, sd) => {
    if (sw < 0.08 || sd < 0.08) return;
    h.plinthBox(pal.bundCurb, cx, topY + curbBaseH * 0.5, cz, sw, curbBaseH, sd);
    h.plinthBox(
      pal.plinthCurb,
      cx,
      topY + curbBaseH + curbCapH * 0.5,
      cz,
      Math.max(0.06, sw - 0.02),
      curbCapH,
      Math.max(0.06, sd - 0.02)
    );
  };

  // Continuous low concrete curbs along West, South, and East edges
  addLowCurb(cxW, zone.z, curbW, spanZ);
  addLowCurb(cxE, zone.z, curbW, spanZ);
  addLowCurb(zone.x, czS, Math.max(0.2, spanX - curbW * 2), curbW);

  // North (-Z) walkway edge curb split cleanly around the front service access path
  const innerSpanX = Math.max(0.4, spanX - curbW * 2);
  const accessW = Math.min(3.0, Math.max(1.6, innerSpanX * 0.28));
  const northSegLen = (innerSpanX - accessW) * 0.5;
  if (northSegLen > 0.25) {
    addLowCurb(cxW + curbW * 0.5 + northSegLen * 0.5, czN, northSegLen, curbW);
    addLowCurb(cxE - curbW * 0.5 - northSegLen * 0.5, czN, northSegLen, curbW);
  }

  // Clean flush service access threshold strip at North entry opening
  h.floorBox(pal.walkwayDeck, zone.x, topY + 0.002, zMin + 0.34, accessW, 0.004, 0.62);

  // 2. Subtle recessed gravel/drainage apron strip along West & South edges
  const gravelMat = pal.makeMat('campus_solar_gravel_apron', {
    color: pal.isLight ? 0xdbe2ea : 0x1e293b,
    roughness: 0.96,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const apronW = Math.min(0.62, Math.max(0.32, Math.min(zone.width, zone.depth) * 0.065));
  const innerW = cxW + curbW * 0.5;
  const innerE = cxE - curbW * 0.5;
  const innerN = czN + curbW * 0.5;
  const innerS = czS - curbW * 0.5;
  const westApronLen = Math.max(0.4, innerS - innerN);
  const southApronLen = Math.max(0.4, innerE - (innerW + apronW));

  // West drainage apron
  h.floorBox(gravelMat, innerW + apronW * 0.5, topY + 0.0012, (innerN + innerS) * 0.5, apronW, 0.0024, westApronLen);
  // South drainage apron (abutting West apron cleanly at SW corner with zero overlap)
  h.floorBox(gravelMat, innerW + apronW + southApronLen * 0.5, topY + 0.0012, innerS - apronW * 0.5, southApronLen, 0.0024, apronW);
  // Crisp inner drainage edging lip defining concrete-to-gravel transition
  h.floorBox(pal.expansionJoint, innerW + apronW, topY + 0.0022, (innerN + innerS - apronW) * 0.5, 0.024, 0.0025, Math.max(0.3, westApronLen - apronW));
  h.floorBox(pal.expansionJoint, innerW + apronW + southApronLen * 0.5, topY + 0.0022, innerS - apronW, southApronLen, 0.0025, 0.024);

  // 3. Sleek flush galvanized ground DC combiner cable tray (West PV arrays -> East Inverter side)
  const trayStartX = Math.min(zone.x - 0.4, innerW + apronW + 0.55);
  const trayEndX = Math.max(zone.x + 0.4, innerE - 0.75);
  const trayLen = Math.max(1.2, trayEndX - trayStartX);
  const trayCx = (trayStartX + trayEndX) * 0.5;
  const trayZ = zone.z;
  const trayW = 0.34;
  const trayTopY = topY + 0.025;

  // Galvanized zinc U-channel tray base & side rails
  h.floorBox('zinc', trayCx, topY + 0.009, trayZ, trayLen, 0.018, trayW);
  for (const side of [-1, 1]) {
    h.structBox('zinc', trayCx, topY + 0.018, trayZ + side * (trayW * 0.5 - 0.018), trayLen, 0.036, 0.036);
  }
  // Subtle dark flush cover strip seated inside the galvanized channel at topY + 0.025
  h.floorBox('dark', trayCx, trayTopY, trayZ, Math.max(0.4, trayLen - 0.08), 0.012, trayW - 0.08);
  // Periodic galvanized hold-down clamp straps
  const clampCount = Math.max(3, Math.floor(trayLen / 1.7) + 1);
  for (let i = 0; i < clampCount; i++) {
    const t = i / (clampCount - 1);
    const kx = trayStartX + 0.14 + t * Math.max(0.2, trayLen - 0.28);
    h.floorBox('steel', kx, trayTopY + 0.008, trayZ, 0.05, 0.006, trayW + 0.02);
  }
  // Flush West combiner entry plate & East inverter stub plate
  for (const endX of [trayStartX + 0.12, trayEndX - 0.12]) {
    h.floorBox('zinc', endX, topY + 0.014, trayZ, 0.26, 0.028, trayW + 0.12);
    h.floorBox('iron', endX, topY + 0.029, trayZ, 0.20, 0.004, trayW + 0.06);
  }

  // 4. Low safety yellow wheel-stop curbs (amber, 0.10m high) along North walkway edge flanking service path
  const wsH = 0.10;
  const wsBaseH = 0.072;
  const wsTopH = wsH - wsBaseH;
  const wsD = 0.16;
  const wsZ = innerN + 0.24;

  const addWheelStop = (wx, len) => {
    if (len < 0.45) return;
    h.plinthBox('amber', wx, topY + wsBaseH * 0.5, wsZ, len, wsBaseH, wsD);
    h.plinthBox('gold', wx, topY + wsBaseH + wsTopH * 0.5, wsZ, Math.max(0.25, len - 0.06), wsTopH, wsD - 0.045);
    // Subtle dark reflective end bands & anchor pins
    for (const s of [-1, 1]) {
      const bx = wx + s * (len * 0.32);
      h.plinthBox('dark', bx, topY + wsH * 0.52, wsZ, 0.10, wsH * 0.88, wsD + 0.006);
      h.structRod('steel', wx + s * (len * 0.44), topY + wsH + 0.004, wsZ, 0.014, 0.012, 'y', 8);
    }
  };

  const placeFlankWheelStops = (startX, endX) => {
    const avail = endX - startX;
    if (avail < 0.7) return;
    const stopCount = avail >= 4.2 ? 2 : 1;
    const gap = 0.45;
    const stopLen = Math.min(1.85, (avail - gap * (stopCount - 1)) / stopCount);
    const totalUsed = stopCount * stopLen + gap * (stopCount - 1);
    const firstCenter = (startX + endX) * 0.5 - totalUsed * 0.5 + stopLen * 0.5;
    for (let i = 0; i < stopCount; i++) {
      addWheelStop(firstCenter + i * (stopLen + gap), stopLen);
    }
  };

  placeFlankWheelStops(innerW + apronW + 0.35, zone.x - accessW * 0.5 - 0.20);
  placeFlankWheelStops(zone.x + accessW * 0.5 + 0.20, innerE - 0.35);

  // 5. Subtle green/white 'SOLAR PV · DC' ground strip near the East inverter pad
  const stripW = Math.min(2.3, Math.max(1.25, zone.width * 0.18));
  const stripD = 0.42;
  const stripX = Math.min(
    innerE - stripW * 0.5 - 0.28,
    Math.max(zone.x + accessW * 0.5 + stripW * 0.5, trayEndX - stripW * 0.45)
  );
  const stripZ = Math.max(wsZ + 0.42, Math.min(trayZ - 0.52, innerN + Math.min(1.15, zone.depth * 0.18)));

  const solarGreenMat = pal.accentMat('#16a34a');
  // Flush white outer border & green inner ground band (always rendered cleanly, including headless Node)
  h.floorBox(pal.walkwayDash, stripX, topY + 0.0022, stripZ, stripW + 0.08, 0.003, stripD + 0.08);
  h.floorBox(solarGreenMat, stripX, topY + 0.0036, stripZ, stripW, 0.003, stripD);

  if (typeof document !== 'undefined' && h.group) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(0, 0, 512, 96);
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 6;
      ctx.strokeRect(5, 5, 502, 86);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 40px "Segoe UI", "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SOLAR PV · DC', 256, 50);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      if (tracker?.textures) tracker.textures.add(tex);

      const stripMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.68,
        metalness: 0.08,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      stripMat.name = `solar_dc_strip_${zone.id || 'zone'}`;
      if (tracker?.materials) tracker.materials.add(stripMat);

      const stripPlate = new THREE.Mesh(new THREE.PlaneGeometry(stripW, stripD), stripMat);
      stripPlate.rotation.x = -Math.PI * 0.5;
      stripPlate.position.set(stripX, topY + 0.0056, stripZ);
      setShadow(stripPlate, false, true);
      stripPlate.name = `solar_dc_ground_strip_${zone.id || 'zone'}`;
      h.group.add(stripPlate);
    }
  }
}

/**
 * c) Raised Sector Plinth + Sector-Specific Industrial Structure + Flush Floor Plaque
 */
function buildZone(root, rawZone, index, slabTopY, pal, w, tracker) {
  const rect = normalizeRect(rawZone, { width: 14, depth: 11 });
  const topY = Number.isFinite(rawZone?.topY) ? rawZone.topY : slabTopY + 0.14;
  const plinthH = Math.max(0.04, topY - slabTopY);
  const archetype = normalizeArchetype(rawZone);
  const accentHex = toHexString(
    rawZone?.accent ?? rawZone?.accentColor ?? rawZone?.color,
    ARCHETYPE_ACCENTS[archetype] || '#0963a0'
  );

  const zone = {
    ...rawZone,
    ...rect,
    topY,
    archetype,
    id: rawZone?.id || `Z${String(index + 1).padStart(2, '0')}`,
  };

  const g = new THREE.Group();
  g.name = `campus_zone_${zone.id}`;
  root.add(g);

  const localW = workshop(g);
  const matBridge = {
    mat: (k) => (typeof k === 'object' ? k : w.mat(k)),
    box: (m, x, y, z, bw, bh, bd) => localW.box(typeof m === 'object' ? m : w.mat(m), x, y, z, bw, bh, bd),
    rod: (m, x, y, z, r, len, axis, n, top) => localW.rod(typeof m === 'object' ? m : w.mat(m), x, y, z, r, len, axis, n, top),
    link: (m, a, b, r, n) => localW.link(typeof m === 'object' ? m : w.mat(m), a, b, r, n),
    ball: (m, x, y, z, r) => localW.ball(typeof m === 'object' ? m : w.mat(m), x, y, z, r),
  };
  const h = makeHelpers(g, matBridge);

  const { x, z, width, depth } = zone;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;

  // Lower chamfered/stepped perimeter foundation curb around raised plinth
  const curbLip = 0.14;
  const curbLowerH = plinthH * 0.55;
  h.plinthBox(
    pal.plinthCurb,
    x,
    slabTopY + curbLowerH * 0.5,
    z,
    width + curbLip * 2,
    curbLowerH,
    depth + curbLip * 2
  );

  // Main raised concrete sector platform deck
  const deck = h.plinthBox(
    pal.plinthDeck,
    x,
    slabTopY + plinthH * 0.5,
    z,
    width,
    plinthH,
    depth
  );
  deck.name = `plinth_deck_${zone.id}`;

  // Crisp top perimeter chamfer trim strips flush on the plinth edges
  const trimW = 0.075;
  const trimY = topY + 0.0012;
  h.floorBox(pal.plinthCurb, x, trimY, z - halfD + trimW * 0.5, width, 0.004, trimW);
  h.floorBox(pal.plinthCurb, x, trimY, z + halfD - trimW * 0.5, width, 0.004, trimW);
  h.floorBox(pal.plinthCurb, x - halfW + trimW * 0.5, trimY, z, trimW, 0.004, depth - trimW * 2);
  h.floorBox(pal.plinthCurb, x + halfW - trimW * 0.5, trimY, z, trimW, 0.004, depth - trimW * 2);

  // Subtle colored industrial zone accent stripe along the front (+Z) edge
  h.floorBox(
    pal.accentMat(accentHex),
    x,
    topY + 0.003,
    z + halfD - 0.14,
    Math.max(0.6, width - 0.24),
    0.005,
    0.11
  );

  // Sector-specific realistic industrial architecture on top of the plinth
  switch (archetype) {
    case 'water-etp':
      buildWaterEtpStructure(h, zone, topY);
      break;
    case 'thermal-canopy':
      buildThermalCanopyStructure(g, h, zone, topY, w);
      break;
    case 'dyeing-curb':
      buildDyeingCurbStructure(h, zone, topY, pal);
      break;
    case 'rolling-mill':
      buildRollingMillStructure(h, zone, topY);
      break;
    case 'dispatch-gantry':
      buildDispatchGantryStructure(h, zone, topY);
      break;
    case 'hvac-pad':
      buildHvacPadStructure(h, zone, topY);
      break;
    case 'substation-fence':
      buildSubstationFenceStructure(g, h, zone, topY, pal, tracker);
      break;
    case 'solar-yard':
      buildSolarYardStructure(h, zone, topY, pal, tracker);
      break;
    default:
      break;
  }

  // Flush architectural zone floor plaque on front-left corner
  if (rawZone?.plaque !== false) {
    buildZonePlaque(g, zone, topY, accentHex, pal, tracker);
  }
}

/**
 * d) Overhead Steel Pipe-Rack Bridges
 */
function normalizePipeRack(spec) {
  let x1, z1, x2, z2;
  if (Array.isArray(spec.from) && Array.isArray(spec.to)) {
    [x1, z1] = spec.from;
    [x2, z2] = spec.to;
  } else if (Array.isArray(spec.start) && Array.isArray(spec.end)) {
    [x1, z1] = spec.start;
    [x2, z2] = spec.end;
  } else if (Number.isFinite(spec.x1) && Number.isFinite(spec.x2)) {
    x1 = spec.x1;
    z1 = spec.z1 ?? 0;
    x2 = spec.x2;
    z2 = spec.z2 ?? 0;
  } else {
    const cx = Number(spec.x ?? 0);
    const cz = Number(spec.z ?? 0);
    const len = Math.max(2, Number(spec.length ?? spec.width ?? 14));
    const axis = String(spec.axis || 'x').toLowerCase();
    if (axis === 'z') {
      x1 = cx; z1 = cz - len * 0.5;
      x2 = cx; z2 = cz + len * 0.5;
    } else {
      x1 = cx - len * 0.5; z1 = cz;
      x2 = cx + len * 0.5; z2 = cz;
    }
  }
  const dx = x2 - x1;
  const dz = z2 - z1;
  const length = Math.hypot(dx, dz);
  const mx = (x1 + x2) * 0.5;
  const mz = (z1 + z2) * 0.5;
  const angle = Math.atan2(-dz, dx);
  const height = Math.max(2.2, Number(spec.height ?? 3.4));
  const span = Math.max(0.9, Number(spec.span ?? spec.width ?? 1.65));
  const stanchionSpacing = Math.max(3.5, Number(spec.stanchionSpacing ?? spec.baySpacing ?? 7.0));
  const pipes = Array.isArray(spec.pipes) && spec.pipes.length > 0 ? spec.pipes : DEFAULT_PIPES;
  return { mx, mz, length, angle, height, span, stanchionSpacing, pipes };
}

function buildPipeRacks(root, pipeRacks, slabTopY, pal, w) {
  if (!Array.isArray(pipeRacks) || pipeRacks.length === 0) return;

  const container = new THREE.Group();
  container.name = 'campus_pipe_racks';
  root.add(container);

  for (let idx = 0; idx < pipeRacks.length; idx++) {
    const spec = pipeRacks[idx];
    if (!spec) continue;
    const rack = normalizePipeRack(spec);
    if (rack.length < 1.0) continue;

    const g = new THREE.Group();
    g.name = `pipe_rack_${spec.id || idx}`;
    g.position.set(rack.mx, slabTopY, rack.mz);
    g.rotation.y = rack.angle;
    container.add(g);

    const localW = workshop(g);
    const resolvePipeMat = (p) => {
      const key = p?.finish ?? p?.color ?? 'pipe';
      if (typeof key === 'string' && finish[key]) return w.mat(key);
      return pal.accentMat(key);
    };
    const h = makeHelpers(g, {
      box: (m, x, y, z, bw, bh, bd) => localW.box(typeof m === 'object' ? m : w.mat(m), x, y, z, bw, bh, bd),
      rod: (m, x, y, z, r, len, axis, n, top) => localW.rod(typeof m === 'object' ? m : w.mat(m), x, y, z, r, len, axis, n, top),
      link: (m, a, b, r, n) => localW.link(typeof m === 'object' ? m : w.mat(m), a, b, r, n),
      ball: (m, x, y, z, r) => localW.ball(typeof m === 'object' ? m : w.mat(m), x, y, z, r),
    });

    const { length, height, span, stanchionSpacing, pipes } = rack;
    const halfL = length * 0.5;
    const halfSpan = span * 0.5;
    const stanchionCount = Math.max(2, Math.ceil(length / stanchionSpacing) + 1);
    const beamY = height;

    // Steel portal H-frame stanchions spaced every ~7m
    const stanchionXs = [];
    for (let i = 0; i < stanchionCount; i++) {
      const t = i / (stanchionCount - 1);
      const sx = -halfL + 0.4 + t * Math.max(0.2, length - 0.8);
      stanchionXs.push(sx);

      // Twin vertical iron columns with zinc baseplates & anchor bolts
      for (const side of [-1, 1]) {
        const cz = side * halfSpan;
        h.structBox('iron', sx, (height + 0.16) * 0.5, cz, 0.14, height + 0.16, 0.14);
        h.structBox('zinc', sx, 0.03, cz, 0.34, 0.06, 0.34);
        // Diagonal knee gusset brace into top crossbar
        h.structLink('iron', [sx, height - 0.62, cz], [sx, beamY - 0.04, cz - side * 0.44], 0.038, 8);
      }

      // Horizontal top portal crossbar + upper tie bar
      h.structBox('iron', sx, beamY, 0, 0.13, 0.16, span + 0.36);
      h.structBox('zinc', sx, beamY + 0.09, 0, 0.16, 0.024, span + 0.32);
    }

    // Longitudinal tie stringers stabilizing the portal frames
    for (const side of [-1, 1]) {
      h.structBox('iron', 0, beamY - 0.12, side * halfSpan, length - 0.6, 0.09, 0.08);
    }

    // Continuous elevated color-coded main utility header pipes
    const usableZ = Math.max(0.4, span - 0.42);
    const pipeCount = pipes.length;
    for (let p = 0; p < pipeCount; p++) {
      const pipeSpec = pipes[p] || {};
      const radius = Math.max(0.035, Number(pipeSpec.radius ?? pipeSpec.r ?? 0.075));
      const pz = pipeCount === 1
        ? 0
        : -usableZ * 0.5 + (p / (pipeCount - 1)) * usableZ;
      const py = beamY + 0.105 + radius + (Number(pipeSpec.tier) || 0) * 0.32;
      const pipeMat = resolvePipeMat(pipeSpec);

      // Main continuous pipe run
      h.structRod(pipeMat, 0, py, pz, radius, length, 'x', 18);

      // End blind flanges
      for (const end of [-1, 1]) {
        h.structRod('steel', end * (halfL - 0.04), py, pz, radius * 1.48, 0.06, 'x', 16);
        h.structRod('dark', end * (halfL + 0.01), py, pz, radius * 1.25, 0.04, 'x', 16);
      }

      // Pipe saddle cradles and periodic flanged joints at each portal stanchion
      for (let i = 0; i < stanchionXs.length; i++) {
        const sx = stanchionXs[i];
        h.structBox('zinc', sx, beamY + 0.105 + radius * 0.25, pz, 0.11, radius * 0.5, radius * 2.1);
        if (i > 0 && i < stanchionXs.length - 1) {
          h.structRod('steel', sx + 0.36, py, pz, radius * 1.38, 0.055, 'x', 14);
        }
      }
    }
  }
}

/**
 * Build a unified, realistic 3D Industrial Factory Campus Platform.
 *
 * @param {object} campusSpec - Campus layout specification:
 *   - mainSlab: { x, z, width, depth, topY, thickness, jointStep }
 *   - walkways: Array<{ x, z, width, depth, orientation?, stripes? }>
 *   - zones: Array<{ id, name|label, x, z, width, depth, topY?, archetype|style, accent?, plaque?, subtitle? }>
 *   - pipeRacks: Array<{ from:[x,z], to:[x,z], height?, span?, stanchionSpacing?, pipes? }>
 * @param {object} [options]
 * @param {boolean} [options.isLight=true] - Calibrate architectural concrete palette for light or dark theme
 * @returns {{ root: THREE.Group, dispose: () => void }}
 */
export function buildPlantCampus3D(campusSpec = {}, { isLight = true } = {}) {
  const root = new THREE.Group();
  root.name = campusSpec?.name || 'industrial_plant_campus_3d';

  const tracker = {
    materials: new Set(),
    textures: new Set(),
  };

  // Shared workshop material pool for all industrial PBR finishes (iron, zinc, amber, etc.)
  const sharedWorkshop = workshop(root);
  const pal = createArchitecturalPalette(Boolean(isLight), tracker);

  // a) Unified Solid Main Concrete Ground Floor Slab
  const mainSlab = buildMainSlab(root, campusSpec?.mainSlab, pal, sharedWorkshop);

  // b) Paved Walkways
  buildWalkways(root, campusSpec?.walkways, mainSlab.topY, pal, sharedWorkshop);

  // c) Raised Sector Plinths + Sector-Specific Industrial Structures + Floor Plaques
  const zones = Array.isArray(campusSpec?.zones) ? campusSpec.zones : [];
  for (let i = 0; i < zones.length; i++) {
    buildZone(root, zones[i], i, mainSlab.topY, pal, sharedWorkshop, tracker);
  }

  // d) Overhead Steel Pipe-Rack Bridges
  buildPipeRacks(root, campusSpec?.pipeRacks, mainSlab.topY, pal, sharedWorkshop);

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;

    const geometries = new Set();
    const materials = new Set(tracker.materials);
    const textures = new Set(tracker.textures);

    root.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      if (obj.material) {
        const list = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of list) {
          if (!m) continue;
          materials.add(m);
          if (m.map) textures.add(m.map);
          if (m.alphaMap) textures.add(m.alphaMap);
          if (m.roughnessMap) textures.add(m.roughnessMap);
          if (m.metalnessMap) textures.add(m.metalnessMap);
          if (m.normalMap) textures.add(m.normalMap);
        }
      }
    });

    for (const tex of textures) tex.dispose?.();
    for (const mat of materials) mat.dispose?.();
    for (const geo of geometries) geo.dispose?.();

    tracker.materials.clear();
    tracker.textures.clear();
    root.clear();
  }

  return { root, dispose };
}
