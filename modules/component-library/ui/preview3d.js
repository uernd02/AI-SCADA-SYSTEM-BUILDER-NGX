// Isolated Three.js 0.180 3D Preview & Library QA Sandbox Viewport
// Renders uploaded .glb assets OR industrial procedural PBR previews with live QA animation.
// Strictly disposes RAF, ResizeObserver, MutationObserver, OrbitControls, geometries, materials, and WebGLRenderer.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  studioFinishes,
  equipmentSpec,
  createDetailedEquipment,
} from '../../_core/geometry3d/equipment3d.js';

function isLightTheme() {
  return document.documentElement?.getAttribute('data-theme') === 'light';
}

const DISPOSABLE_TEXTURE_MAPS = Object.freeze([
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
]);

function disposeObjectTree(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.isInstancedMesh) {
      obj.dispose?.();
    }
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const key of DISPOSABLE_TEXTURE_MAPS) {
          if (mat[key] && !mat[key].userData?._sharedTemplateTexture && typeof mat[key].dispose === 'function') {
            mat[key].dispose();
          }
        }
        mat.dispose?.();
      }
    }
  });
}

function buildProceduralIndustrialModel(component, lightMode) {
  const group = new THREE.Group();
  group.name = 'procedural_root';

  const role = String(component?.isaRole || '').toLowerCase();
  const cat = String(component?.categorySlug || '').toLowerCase();
  const hint = `${role} ${cat} ${String(component?.slug || '').toLowerCase()}`;

  const bodyHex = lightMode ? 0x5c6d82 : 0x3b485b;
  const darkHex = lightMode ? 0x334155 : 0x1e2633;
  const trimHex = lightMode ? 0x94a3b8 : 0x94a3b8;

  const baseMat = new THREE.MeshStandardMaterial({ color: darkHex, metalness: 0.55, roughness: 0.45 });
  const casingMat = new THREE.MeshStandardMaterial({ color: bodyHex, metalness: 0.62, roughness: 0.34 });
  const rotorMat = new THREE.MeshStandardMaterial({ color: trimHex, metalness: 0.78, roughness: 0.24 });
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: 0x10b981,
    emissiveIntensity: 0.75,
    roughness: 0.2,
    metalness: 0.1,
  });

  // Base steel skid
  const skid = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.14, 1.3), baseMat);
  skid.position.y = 0.07;
  group.add(skid);

  if (/(pump|motor|rotat|compressor|fan|blower)/.test(hint)) {
    const volute = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.44, 24), casingMat);
    volute.name = 'part_casing';
    volute.rotation.z = Math.PI / 2;
    volute.position.set(0.28, 0.62, 0);
    group.add(volute);

    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.78, 20), baseMat);
    motor.rotation.z = Math.PI / 2;
    motor.position.set(-0.34, 0.54, 0);
    group.add(motor);

    const rotor = new THREE.Group();
    rotor.name = 'part_rotor';
    rotor.position.set(0.52, 0.62, 0);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.58, 0.1), rotorMat);
      blade.rotation.x = (i * Math.PI) / 4;
      rotor.add(blade);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.12, 16), rotorMat);
    hub.rotation.z = Math.PI / 2;
    rotor.add(hub);
    group.add(rotor);

    const discharge = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.52, 16), rotorMat);
    discharge.position.set(0.28, 1.12, 0);
    group.add(discharge);

    const suction = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.36, 16), rotorMat);
    suction.rotation.z = Math.PI / 2;
    suction.position.set(-0.84, 0.54, 0);
    group.add(suction);
  } else if (/(tank|vessel|silo|reservoir|drum)/.test(hint)) {
    const shellMat = new THREE.MeshStandardMaterial({
      color: bodyHex,
      metalness: 0.45,
      roughness: 0.32,
      transparent: true,
      opacity: 0.48,
    });
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.68, 1.75, 28), shellMat);
    shell.name = 'part_casing';
    shell.position.y = 1.04;
    group.add(shell);

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(0.68, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      casingMat
    );
    dome.position.y = 1.91;
    group.add(dome);

    const liquidMat = new THREE.MeshStandardMaterial({
      color: 0x22c3e6,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.4,
      roughness: 0.2,
      metalness: 0.1,
    });
    const liquid = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.56, 24), liquidMat);
    liquid.name = 'part_liquid';
    liquid.position.y = 0.96;
    liquid.userData.baseHeight = 1.56;
    liquid.userData.baseBottomY = 0.18;
    group.add(liquid);
  } else if (/(valve|actuator|damper)/.test(hint)) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1.35, 20), casingMat);
    pipe.name = 'part_casing';
    pipe.rotation.z = Math.PI / 2;
    pipe.position.y = 0.56;
    group.add(pipe);

    const flangeL = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 20), baseMat);
    flangeL.rotation.z = Math.PI / 2;
    flangeL.position.set(-0.68, 0.56, 0);
    group.add(flangeL);

    const flangeR = flangeL.clone();
    flangeR.position.x = 0.68;
    group.add(flangeR);

    const bonnet = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.55, 16), baseMat);
    bonnet.position.y = 0.88;
    group.add(bonnet);

    const wheel = new THREE.Mesh(
      new THREE.TorusGeometry(0.28, 0.05, 10, 24),
      new THREE.MeshStandardMaterial({ color: 0xe5a00d, metalness: 0.45, roughness: 0.35 })
    );
    wheel.name = 'part_valve_disc';
    wheel.rotation.x = Math.PI / 2;
    wheel.position.y = 1.24;
    group.add(wheel);
  } else if (/(breaker|switchgear|transformer|electrical|power|inverter|solar|renewable)/.test(hint)) {
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.18, 1.55, 0.88), casingMat);
    cabinet.name = 'part_casing';
    cabinet.position.y = 0.92;
    group.add(cabinet);

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.06, 1.4, 0.04), baseMat);
    door.position.set(0, 0.92, 0.45);
    group.add(door);

    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.26, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x0ea5e9, emissive: 0x0369a1, emissiveIntensity: 0.55 })
    );
    screen.position.set(0, 1.26, 0.48);
    group.add(screen);

    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.1), rotorMat);
    handle.name = 'part_valve_disc';
    handle.position.set(0.32, 0.86, 0.5);
    group.add(handle);
  } else if (/(chiller|hvac|thermal|cooler)/.test(hint)) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.95, 0.9), casingMat);
    body.name = 'part_casing';
    body.position.y = 0.62;
    group.add(body);

    const fanShroud = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.14, 24), baseMat);
    fanShroud.position.set(0, 1.16, 0);
    group.add(fanShroud);

    const fan = new THREE.Group();
    fan.name = 'part_rotor';
    fan.userData.spinAxis = 'y';
    fan.position.set(0, 1.18, 0);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.03, 0.11), rotorMat);
      blade.rotation.y = (i * Math.PI) / 4;
      fan.add(blade);
    }
    group.add(fan);
  } else {
    // Instrumentation / Sensor / Meter / Generic Industrial Unit
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.15, 0.72), casingMat);
    housing.name = 'part_casing';
    housing.position.y = 0.72;
    group.add(housing);

    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.06, 24), baseMat);
    dial.rotation.x = Math.PI / 2;
    dial.position.set(0, 0.85, 0.37);
    group.add(dial);

    const barMat = new THREE.MeshStandardMaterial({ color: 0x22c3e6, emissive: 0x0c4a6e, emissiveIntensity: 0.4 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.55, 0.06), barMat);
    bar.name = 'part_liquid';
    bar.position.set(0, 0.74, 0.4);
    bar.userData.baseHeight = 0.55;
    bar.userData.baseBottomY = 0.46;
    group.add(bar);
  }

  // Status Beacon LED (present on all procedural previews)
  const ledPost = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.18, 12), baseMat);
  ledPost.position.set(0.68, 0.22, 0.46);
  group.add(ledPost);

  const led = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 12), ledMat);
  led.name = 'part_status_led';
  led.position.set(0.68, 0.34, 0.46);
  group.add(led);

  // Subtle dimensional ratio scaling based on component defaultWidth / defaultHeight / defaultDepth
  const dw = Number(component?.defaultWidth) || 120;
  const dh = Number(component?.defaultHeight) || 120;
  const dd = Number(component?.defaultDepth) || 120;
  const maxDim = Math.max(dw, dh, dd, 1);
  const sx = THREE.MathUtils.clamp((dw / maxDim) * 1.15, 0.72, 1.25);
  const sy = THREE.MathUtils.clamp((dh / maxDim) * 1.15, 0.72, 1.25);
  const sz = THREE.MathUtils.clamp((dd / maxDim) * 1.15, 0.72, 1.25);
  group.scale.set(sx, sy, sz);

  return group;
}

function normalizeAndGroundModel(root) {
  const wrapper = new THREE.Group();
  wrapper.add(root);
  wrapper.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return wrapper;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxAxis = Math.max(size.x, size.y, size.z, 0.001);
  const scale = 2.05 / maxAxis;
  root.scale.multiplyScalar(scale);
  root.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(root);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);
  root.position.x -= scaledCenter.x;
  root.position.z -= scaledCenter.z;
  root.position.y -= scaledBox.min.y;

  return wrapper;
}

function collectQaBindings(root, component) {
  const bindings = {
    rotors: [],
    liquids: [],
    valves: [],
    leds: [],
    casings: [],
  };

  const partHintByTarget = new Map();
  if (Array.isArray(component?.parts)) {
    for (const p of component.parts) {
      if (p?.targetNode) {
        partHintByTarget.set(String(p.targetNode).toLowerCase(), p.animationType || 'color');
      }
    }
  }

  const isV6Model = Boolean(component?.metadata?.v6 || String(component?.slug || component?.id || '').startsWith('v6-'));

  root.traverse((obj) => {
    if (obj.userData?.equipmentLabel) return;
    const rawName = String(obj.name || '');
    const lower = rawName.toLowerCase();
    if (!lower) return;

    // For V6 procedural models, only bind explicit part_* nodes (never regex-match subassembly names like 'Motorized gate valve')
    if (isV6Model) {
      if (lower === 'part_rotor') bindings.rotors.push(obj);
      else if (lower === 'part_status_led') bindings.leds.push(obj);
      return;
    }

    const explicitAnim = partHintByTarget.get(lower);

    if (explicitAnim === 'rotate' || /rotor|impeller|fan|blade|shaft|turbine/.test(lower)) {
      bindings.rotors.push(obj);
    } else if (explicitAnim === 'fill' || /liquid|level|fill|bar/.test(lower)) {
      if (obj.userData.baseHeight === undefined) {
        const box = new THREE.Box3().setFromObject(obj);
        const h = Math.max(0.1, box.max.y - box.min.y);
        obj.userData.baseHeight = h;
        obj.userData.baseBottomY = obj.position.y - h / 2;
      }
      bindings.liquids.push(obj);
    } else if (explicitAnim === 'rotate_angle' || explicitAnim === 'needle' || /valve|disc|damper|breaker|handle|needle/.test(lower)) {
      bindings.valves.push(obj);
    } else if (explicitAnim === 'color' || /status|led|alarm|indicator|beacon/.test(lower)) {
      if (/casing|body|shell|housing/.test(lower)) {
        bindings.casings.push(obj);
      } else {
        bindings.leds.push(obj);
      }
    } else if (/casing|body|shell|housing/.test(lower)) {
      bindings.casings.push(obj);
    }
  });

  return bindings;
}

function setMeshEmissive(obj, colorHex, emissiveHex, intensity) {
  obj.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of mats) {
      if (mat.color && colorHex !== null) mat.color.setHex(colorHex);
      if (mat.emissive && emissiveHex !== null) {
        mat.emissive.setHex(emissiveHex);
        mat.emissiveIntensity = intensity;
      }
    }
  });
}

/**
 * Create an isolated Three.js 3D Preview viewport for the Component Library Inspector.
 *
 * @param {HTMLElement} container
 */
export function createPreview3D(container) {
  let disposed = false;
  let rafId = null;
  let prevTime = performance.now();
  let loadSeq = 0;
  let activeWrapper = null;
  let bindings = { rotors: [], liquids: [], valves: [], leds: [], casings: [] };

  const qaState = {
    running: false,
    fault: false,
    levelPct: 55,
    rpm: 1450,
  };

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.set(2.8, 2.1, 3.1);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';

  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 1.2;
  controls.maxDistance = 12;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 0.85, 0);

  // Studio 3-point lighting
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.15);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
  keyLight.position.set(4.5, 6.5, 4.0);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
  rimLight.position.set(-4.0, 3.2, -3.5);
  scene.add(rimLight);

  let gridHelper = null;
  function applyThemePalette() {
    const light = isLightTheme();
    scene.background = new THREE.Color(light ? 0xedf1f6 : 0x0b0e12);
    hemiLight.intensity = light ? 1.35 : 1.05;
    if (gridHelper) {
      scene.remove(gridHelper);
      gridHelper.geometry?.dispose?.();
      if (Array.isArray(gridHelper.material)) {
        gridHelper.material.forEach((m) => m?.dispose?.());
      } else {
        gridHelper.material?.dispose?.();
      }
    }
    gridHelper = new THREE.GridHelper(
      8,
      16,
      light ? 0x94a3b8 : 0x252b35,
      light ? 0xcbd5e1 : 0x171c24
    );
    scene.add(gridHelper);
  }
  applyThemePalette();

  function isContainerVisible() {
    if (disposed) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (!container || !container.isConnected) return false;
    return container.clientWidth > 4 && container.clientHeight > 4;
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startLoop() {
    if (disposed || rafId !== null || !isContainerVisible()) return;
    prevTime = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  function resize() {
    if (disposed) return;
    const rawW = container.clientWidth || 0;
    const rawH = container.clientHeight || 0;
    if (rawW <= 4 || rawH <= 4) {
      stopLoop();
      return;
    }
    camera.aspect = rawW / rawH;
    camera.updateProjectionMatrix();
    renderer.setSize(rawW, rawH, false);
    startLoop();
  }

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container);

  const onVisibilityChange = () => {
    if (isContainerVisible()) {
      resize();
      startLoop();
    } else {
      stopLoop();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const themeObserver = new MutationObserver(() => applyThemePalette());
  if (document.documentElement) {
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  const loader = new GLTFLoader();
  const v6Finishes = studioFinishes();
  const V6_VESSEL_KINDS = new Set(['tank', 'mixer', 'filter', 'boiler', 'separator']);
  const V6_MOVER_KINDS = new Set(['fan', 'ahu', 'conveyor', 'filler', 'camera', 'roller']);
  let v6Environment = null;
  let activeV6Model = null;
  let activeV6Kind = '';

  function setPreviewLighting(isV6) {
    if (isV6 && !v6Environment && renderer.extensions.has('EXT_color_buffer_float')) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      try {
        v6Environment = pmrem.fromScene(room, 0.025);
      } finally {
        room.dispose();
        pmrem.dispose();
      }
    }
    scene.environment = isV6 ? (v6Environment?.texture || null) : null;
    scene.environmentIntensity = 0.61;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isV6 ? 0.79 : 1.08;
    keyLight.color.setHex(isV6 ? 0xfff1dd : 0xffffff);
    keyLight.intensity = isV6 ? 2.9 : 1.35;
    rimLight.color.setHex(isV6 ? 0xcce5ff : 0x38bdf8);
    rimLight.intensity = isV6 ? 1.45 : 0.55;
  }

  function resetCamera() {
    camera.position.set(2.8, 2.05, 3.0);
    controls.target.set(0, 0.85, 0);
    controls.update();
  }

  function clearActiveModel() {
    if (activeWrapper) {
      scene.remove(activeWrapper);
      disposeObjectTree(activeWrapper);
      activeWrapper = null;
    }
    activeV6Model = null;
    activeV6Kind = '';
    bindings = { rotors: [], liquids: [], valves: [], leds: [], casings: [] };
  }

  async function loadComponent(component) {
    const seq = ++loadSeq;
    clearActiveModel();
    if (disposed || !component) return { source: 'none', matchedParts: [] };

    let loadedScene = null;
    let source = 'procedural';

    const glbUrl = component?.assets?.['3d']?.mountedUrl || component?.assets?.['3d']?.url || '';
    if (component.has3d && glbUrl) {
      loadedScene = await new Promise((resolve) => {
        loader.load(
          glbUrl,
          (gltf) => resolve(gltf?.scene || null),
          undefined,
          () => resolve(null)
        );
      });
      if (loadedScene) {
        source = 'glb';
      }
    }

    if (disposed || seq !== loadSeq) {
      if (loadedScene) disposeObjectTree(loadedScene);
      return { source: 'cancelled', matchedParts: [] };
    }

    let detailedV6 = null;
    if (!loadedScene) {
      const spec = equipmentSpec({ label: component.name || component.slug || component.id }, component);
      if (spec) {
        detailedV6 = createDetailedEquipment(spec);
        if (detailedV6) {
          v6Finishes.apply(detailedV6);
          activeV6Model = detailedV6;
          activeV6Kind = spec.kind || '';
        }
      }
    }

    setPreviewLighting(Boolean(detailedV6));
    const modelRoot = loadedScene || detailedV6 || buildProceduralIndustrialModel(component, isLightTheme());
    activeWrapper = normalizeAndGroundModel(modelRoot);
    scene.add(activeWrapper);
    bindings = collectQaBindings(activeWrapper, component);
    resetCamera();
    resize();

    const matchedParts = [
      ...bindings.rotors.map((o) => o.name),
      ...bindings.liquids.map((o) => o.name),
      ...bindings.valves.map((o) => o.name),
      ...bindings.leds.map((o) => o.name),
    ];
    return { source, matchedParts };
  }

  function setQaState(next = {}) {
    if (typeof next.running === 'boolean') qaState.running = next.running;
    if (typeof next.fault === 'boolean') qaState.fault = next.fault;
    if (Number.isFinite(Number(next.levelPct))) {
      qaState.levelPct = THREE.MathUtils.clamp(Number(next.levelPct), 0, 100);
    }
    if (Number.isFinite(Number(next.rpm))) {
      qaState.rpm = THREE.MathUtils.clamp(Number(next.rpm), 0, 3600);
    }
  }

  function tick(now) {
    if (disposed) {
      rafId = null;
      return;
    }
    if (!isContainerVisible()) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(tick);

    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
    prevTime = now;

    // 1. Spin rotor parts proportional to RPM
    if (qaState.running && !qaState.fault && qaState.rpm > 0) {
      const radPerSec = (qaState.rpm / 60) * Math.PI * 0.22;
      for (const rotor of bindings.rotors) {
        if (rotor.userData?.spinAxis === 'y') {
          rotor.rotation.y += radPerSec * dt;
        } else if (rotor.userData?.spinAxis === 'z') {
          rotor.rotation.z += radPerSec * dt;
        } else {
          rotor.rotation.x += radPerSec * dt;
        }
      }
    }

    // 2. Liquid level fill height
    const frac = Math.max(0.04, qaState.levelPct / 100);
    for (const liq of bindings.liquids) {
      const baseH = liq.userData.baseHeight || 1.5;
      const baseBottomY = liq.userData.baseBottomY ?? 0.2;
      liq.scale.y = frac;
      liq.position.y = baseBottomY + (baseH * frac) / 2;
    }
    if (typeof activeV6Model?.userData?.move === 'function') {
      if (V6_VESSEL_KINDS.has(activeV6Kind)) {
        activeV6Model.userData.move(1, now * 0.001, frac);
      } else if (V6_MOVER_KINDS.has(activeV6Kind)) {
        const moverVal = qaState.running && !qaState.fault ? qaState.rpm : 0;
        activeV6Model.userData.move(moverVal, now * 0.001);
      }
    }
    if (typeof activeV6Model?.userData?.setFraction === 'function') {
      activeV6Model.userData.setFraction(frac);
    }
    if (typeof activeV6Model?.userData?.showReading === 'function') {
      activeV6Model.userData.showReading(qaState.levelPct);
    }

    // 3. Valve / actuator / breaker angle
    const valveRad = ((qaState.levelPct / 100) * Math.PI) / 2;
    for (const valve of bindings.valves) {
      valve.rotation.z = valveRad;
    }

    // 4. Status LED & subtle casing emissive feedback
    const pulse = 0.55 + 0.45 * Math.sin(now * 0.01);
    for (const led of bindings.leds) {
      if (qaState.fault) {
        setMeshEmissive(led, 0xef4444, 0xef4444, 0.6 + pulse * 0.9);
      } else if (qaState.running) {
        setMeshEmissive(led, 0x10b981, 0x10b981, 0.9);
      } else {
        setMeshEmissive(led, 0x64748b, 0x1e293b, 0.15);
      }
    }

    for (const casing of bindings.casings) {
      if (qaState.fault) {
        setMeshEmissive(casing, null, 0x7f1d1d, 0.18 + pulse * 0.22);
      } else if (qaState.running) {
        setMeshEmissive(casing, null, 0x064e3b, 0.14);
      } else {
        setMeshEmissive(casing, null, 0x000000, 0);
      }
    }

    controls.update();
    renderer.render(scene, camera);
  }
  resize();
  startLoop();

  function dispose() {
    if (disposed) return;
    disposed = true;
    loadSeq++;
    stopLoop();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    resizeObserver.disconnect();
    themeObserver.disconnect();
    clearActiveModel();
    v6Environment?.dispose?.();
    v6Environment = null;
    v6Finishes.dispose();
    if (gridHelper) {
      scene.remove(gridHelper);
      gridHelper.geometry?.dispose?.();
      if (Array.isArray(gridHelper.material)) {
        gridHelper.material.forEach((m) => m?.dispose?.());
      } else {
        gridHelper.material?.dispose?.();
      }
      gridHelper = null;
    }
    controls.dispose();
    renderer.dispose();
    if (renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
  }

  return {
    loadComponent,
    setQaState,
    resetCamera,
    resize,
    dispose,
  };
}
