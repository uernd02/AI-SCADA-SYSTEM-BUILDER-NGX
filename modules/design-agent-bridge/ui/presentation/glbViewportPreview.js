// Self-Contained Three.js 3D `.glb` Interactive Preview Viewport for Design Builder AI.
// Clean Layer Architecture:
//   - Presentation ONLY: lazily imports `three`, `OrbitControls`, `GLTFLoader` via importmap
//     (`/vendor/three/`), renders base64 `.glb` buffers or same-origin `glbUrl`s.
//   - Strictly disposes RAF, ResizeObserver, visibility listener, OrbitControls, PMREM env,
//     GridHelper, geometries, materials, textures, and WebGLRenderer on `dispose()`.
//   - Fails gracefully with an info card when WebGL is unavailable or GLB fails to load.

import { escHtml, sanitizeBase64 } from '../domain/threadState.js';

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

let cachedThreeModulesPromise = null;

function loadThreeModules() {
  if (!cachedThreeModulesPromise) {
    cachedThreeModulesPromise = (async () => {
      try {
        const [THREE, orbitMod, gltfMod, envMod] = await Promise.all([
          import('three'),
          import('three/addons/controls/OrbitControls.js'),
          import('three/addons/loaders/GLTFLoader.js'),
          import('three/addons/environments/RoomEnvironment.js').catch(() => null),
        ]);
        return {
          THREE,
          OrbitControls: orbitMod.OrbitControls,
          GLTFLoader: gltfMod.GLTFLoader,
          RoomEnvironment: envMod?.RoomEnvironment || null,
        };
      } catch {
        const [THREE, orbitMod, gltfMod, envMod] = await Promise.all([
          import('/vendor/three/three.module.min.js'),
          import('/vendor/three/addons/controls/OrbitControls.js'),
          import('/vendor/three/GLTFLoader.js'),
          import('/vendor/three/addons/environments/RoomEnvironment.js').catch(() => null),
        ]);
        return {
          THREE,
          OrbitControls: orbitMod.OrbitControls,
          GLTFLoader: gltfMod.GLTFLoader,
          RoomEnvironment: envMod?.RoomEnvironment || null,
        };
      }
    })().catch((err) => {
      cachedThreeModulesPromise = null;
      throw err;
    });
  }
  return cachedThreeModulesPromise;
}

function toSafeSameOriginUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//')) return '';
  if (/[\s"'<>\\]/.test(s)) return '';
  return s;
}

function decodeBase64ToArrayBuffer(b64) {
  const clean = sanitizeBase64(b64);
  if (!clean) return null;
  const binStr = atob(clean);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes.buffer;
}

function disposeObjectTree(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.isInstancedMesh && typeof obj.dispose === 'function') {
      obj.dispose();
    }
    if (obj.geometry && typeof obj.geometry.dispose === 'function') {
      obj.geometry.dispose();
    }
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const key of DISPOSABLE_TEXTURE_MAPS) {
          if (mat[key] && typeof mat[key].dispose === 'function') {
            mat[key].dispose();
          }
        }
        if (typeof mat.dispose === 'function') {
          mat.dispose();
        }
      }
    }
  });
}

function countSceneStats(root) {
  let triangles = 0;
  let meshes = 0;
  if (!root) return { triangles, meshes };
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    meshes += 1;
    const geom = obj.geometry;
    if (geom.index) {
      triangles += Math.floor(geom.index.count / 3);
    } else if (geom.attributes?.position) {
      triangles += Math.floor(geom.attributes.position.count / 3);
    }
  });
  return { triangles, meshes };
}

let cachedWebGlSupported = null;

function isWebGlSupported() {
  if (cachedWebGlSupported !== null) return cachedWebGlSupported;
  if (typeof document === 'undefined') {
    cachedWebGlSupported = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    const supported = Boolean(gl);
    if (gl) {
      try {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // ignore probe context release failure
      }
    }
    cachedWebGlSupported = supported;
    return supported;
  } catch {
    cachedWebGlSupported = false;
    return false;
  }
}

/**
 * Mount a self-contained interactive Three.js 3D `.glb` Preview inside `hostEl`.
 *
 * @param {HTMLElement} hostEl
 * @param {{
 *   base64Glb?: string,
 *   glbUrl?: string,
 *   title?: string,
 * }} [options]
 * @returns {{ dispose: () => void }}
 */
export function mountGlbPreview(hostEl, { base64Glb = '', glbUrl = '', title = '3D Model' } = {}) {
  if (!hostEl) {
    return { dispose() {} };
  }

  let disposed = false;
  let rafId = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let modelRoot = null;
  let gridHelper = null;
  let envRenderTarget = null;
  let resizeObserver = null;
  let autoRotate = false;
  let initialCamPos = null;
  let initialTarget = null;

  const safeTitle = String(title || '3D Model').trim() || '3D Model';
  const safeGlbUrl = toSafeSameOriginUrl(glbUrl);
  const hasBase64 = Boolean(sanitizeBase64(base64Glb));

  const wrapper = document.createElement('div');
  wrapper.className = 'dai-glb-viewport';
  wrapper.innerHTML = `
    <div class="dai-glb-hud-top">
      <div class="dai-glb-title-group">
        <span class="dai-glb-badge">3D GLB</span>
        <span class="dai-glb-title" title="${escHtml(safeTitle)}">${escHtml(safeTitle)}</span>
      </div>
      <div class="dai-glb-controls">
        <button type="button" class="dai-glb-btn" data-glb-act="rotate" title="Toggle Auto-Rotate">↻ Spin</button>
        <button type="button" class="dai-glb-btn" data-glb-act="reset" title="Reset Camera View">Reset</button>
      </div>
    </div>
    <div class="dai-glb-canvas-slot" data-glb-canvas-slot="1">
      <div class="dai-glb-status" data-glb-status="1">
        <span class="dai-pulse-dot"></span>
        <span>Initializing 3D Studio Viewport…</span>
      </div>
    </div>
    <div class="dai-glb-hud-bottom">
      <span data-glb-stats>Loading glTF 2.0 geometry…</span>
      <span>Drag orbit · Scroll zoom · Right-drag pan</span>
    </div>
  `;

  hostEl.innerHTML = '';
  hostEl.appendChild(wrapper);

  const canvasSlot = wrapper.querySelector('[data-glb-canvas-slot]');
  const statsEl = wrapper.querySelector('[data-glb-stats]');
  const rotateBtn = wrapper.querySelector('[data-glb-act="rotate"]');
  const resetBtn = wrapper.querySelector('[data-glb-act="reset"]');

  function renderFallback(headline, detail) {
    if (disposed || !canvasSlot) return;
    canvasSlot.innerHTML = `
      <div class="dai-glb-fallback">
        <div class="dai-glb-fallback-icon" aria-hidden="true">⬡</div>
        <div class="dai-glb-fallback-title">${escHtml(headline)}</div>
        <div class="dai-glb-fallback-sub">${escHtml(detail)}</div>
      </div>
    `;
    if (statsEl) statsEl.textContent = '3D preview unavailable';
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  /**
   * Release all GPU/WebGL resources idempotently (safe to call on error, empty-model fallback,
   * early async cancellation, or full `dispose()`).
   */
  function releaseGpuResources() {
    stopLoop();

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    resizeObserver?.disconnect();
    resizeObserver = null;

    if (modelRoot) {
      scene?.remove(modelRoot);
      disposeObjectTree(modelRoot);
      modelRoot = null;
    }

    if (gridHelper) {
      scene?.remove(gridHelper);
      gridHelper.geometry?.dispose?.();
      if (Array.isArray(gridHelper.material)) {
        gridHelper.material.forEach((m) => m?.dispose?.());
      } else {
        gridHelper.material?.dispose?.();
      }
      gridHelper = null;
    }

    if (envRenderTarget) {
      if (scene) scene.environment = null;
      envRenderTarget.dispose?.();
      envRenderTarget = null;
    }

    if (controls) {
      controls.dispose();
      controls = null;
    }

    if (renderer) {
      try {
        renderer.forceContextLoss?.();
      } catch {
        // ignore context-loss errors on already lost context
      }
      renderer.dispose();
      if (renderer.domElement?.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer = null;
    }

    scene = null;
    camera = null;
  }

  function isVisible() {
    if (disposed) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (!wrapper.isConnected) return false;
    return wrapper.offsetWidth > 0 && wrapper.offsetHeight > 0;
  }

  function tick() {
    if (disposed) {
      rafId = null;
      return;
    }
    if (!isVisible()) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(tick);
    if (controls) {
      controls.autoRotate = autoRotate;
      controls.update();
    }
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
    }
  }

  function startLoop() {
    if (disposed || rafId !== null || !renderer) return;
    if (!isVisible()) return;
    rafId = requestAnimationFrame(tick);
  }

  function handleResize() {
    if (disposed || !renderer || !camera || !canvasSlot) return;
    const w = Math.max(120, Math.floor(canvasSlot.clientWidth || 380));
    const h = Math.max(120, Math.floor(canvasSlot.clientHeight || 260));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (scene) {
      renderer.render(scene, camera);
    }
    startLoop();
  }

  function onVisibilityChange() {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  }

  function onRotateClick() {
    autoRotate = !autoRotate;
    rotateBtn?.classList.toggle('is-active', autoRotate);
    if (controls) {
      controls.autoRotate = autoRotate;
    }
  }

  function onResetClick() {
    if (!camera || !controls || !initialCamPos || !initialTarget) return;
    camera.position.copy(initialCamPos);
    controls.target.copy(initialTarget);
    controls.update();
  }

  rotateBtn?.addEventListener('click', onRotateClick);
  resetBtn?.addEventListener('click', onResetClick);

  if (!hasBase64 && !safeGlbUrl) {
    renderFallback(
      safeTitle,
      'No binary .glb payload or Design Library 3D URL is attached to this preview.'
    );
  } else if (!isWebGlSupported()) {
    renderFallback(
      'WebGL 3D Context Unavailable',
      `Your browser or virtual display does not currently expose WebGL for "${safeTitle}". You can still download the .glb bundle below.`
    );
  } else {
    // Async mount — guarded strictly by `disposed` after every await
    (async () => {
      try {
        const { THREE, OrbitControls, GLTFLoader, RoomEnvironment } = await loadThreeModules();
        if (disposed) return;

        const width = Math.max(120, Math.floor(canvasSlot.clientWidth || 380));
        const height = Math.max(120, Math.floor(canvasSlot.clientHeight || 260));

        try {
          renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: true,
            powerPreference: 'high-performance',
          });
        } catch (glErr) {
          renderFallback(
            'WebGL Initialization Failed',
            glErr?.message || 'Could not initialize hardware 3D renderer.'
          );
          return;
        }

        if (disposed) {
          releaseGpuResources();
          return;
        }

        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height, false);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;
        if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
          renderer.outputColorSpace = THREE.SRGBColorSpace;
        }

        scene = new THREE.Scene();
        scene.background = new THREE.Color(0x0f1824);

        // Industrial studio IBL environment for realistic metallic PBR surfaces
        if (RoomEnvironment && THREE.PMREMGenerator) {
          try {
            const pmrem = new THREE.PMREMGenerator(renderer);
            const roomEnv = new RoomEnvironment();
            envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
            scene.environment = envRenderTarget.texture;
            roomEnv.dispose?.();
            pmrem.dispose();
          } catch {
            // Fall back smoothly to directional studio lights
          }
        }

        // Soft 3-point industrial studio lighting
        const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x1e293b, 0.95);
        scene.add(hemi);

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
        keyLight.position.set(5.5, 9, 7);
        scene.add(keyLight);

        const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
        fillLight.position.set(-6.5, 4.5, -4);
        scene.add(fillLight);

        const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.42);
        rimLight.position.set(0, 3.5, -8);
        scene.add(rimLight);

        // Subtle engineering floor grid
        gridHelper = new THREE.GridHelper(8, 16, 0x334155, 0x1a2636);
        gridHelper.position.y = 0;
        scene.add(gridHelper);

        camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 120);
        camera.position.set(2.8, 2.1, 3.2);

        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.07;
        controls.autoRotate = false;
        controls.autoRotateSpeed = 1.6;
        controls.maxPolarAngle = Math.PI * 0.495;

        // Load GLB from base64 ArrayBuffer or same-origin URL
        const loader = new GLTFLoader();
        const loadedGltf = await new Promise((resolve, reject) => {
          if (hasBase64) {
            try {
              const buffer = decodeBase64ToArrayBuffer(base64Glb);
              if (!buffer || buffer.byteLength < 12) {
                reject(new Error('Decoded .glb binary buffer is empty or invalid.'));
                return;
              }
              loader.parse(buffer, '', resolve, reject);
            } catch (parseErr) {
              reject(parseErr);
            }
          } else {
            loader.load(safeGlbUrl, resolve, undefined, reject);
          }
        });

        const root = loadedGltf?.scene || loadedGltf?.scenes?.[0] || null;
        if (disposed) {
          if (root) disposeObjectTree(root);
          releaseGpuResources();
          return;
        }
        if (!root) {
          releaseGpuResources();
          renderFallback('Empty 3D Scene', `The glTF binary for "${safeTitle}" contains no meshes.`);
          return;
        }

        // Normalize scale, center XZ, and ground on y = 0
        const wrapperGroup = new THREE.Group();
        wrapperGroup.name = 'dai_glb_normalized_root';
        wrapperGroup.add(root);

        const rawBox = new THREE.Box3().setFromObject(root);
        if (rawBox.isEmpty()) {
          disposeObjectTree(wrapperGroup);
          releaseGpuResources();
          renderFallback(
            'Empty 3D Geometry',
            `The glTF model for "${safeTitle}" has no renderable mesh geometry.`
          );
          return;
        }
        const rawSize = new THREE.Vector3();
        const rawCenter = new THREE.Vector3();
        rawBox.getSize(rawSize);
        rawBox.getCenter(rawCenter);

        const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.001);
        const targetSpan = 2.4;
        const normScale = targetSpan / maxDim;
        root.scale.multiplyScalar(normScale);

        // Recompute grounded bounding box after normalization
        wrapperGroup.updateMatrixWorld(true);
        const normBox = new THREE.Box3().setFromObject(root);
        const normCenter = new THREE.Vector3();
        const normSize = new THREE.Vector3();
        normBox.getCenter(normCenter);
        normBox.getSize(normSize);

        root.position.x -= normCenter.x;
        root.position.z -= normCenter.z;
        root.position.y -= normBox.min.y;

        modelRoot = wrapperGroup;
        scene.add(modelRoot);

        // Frame camera cleanly onto grounded bounding sphere
        const framedBox = new THREE.Box3().setFromObject(modelRoot);
        const sphere = new THREE.Sphere();
        framedBox.getBoundingSphere(sphere);
        const radius = Math.max(sphere.radius, 0.4);
        const fovRad = (camera.fov * Math.PI) / 180;
        const dist = (radius / Math.sin(fovRad / 2)) * 1.18;

        initialTarget = sphere.center.clone();
        initialCamPos = new THREE.Vector3(
          initialTarget.x + dist * 0.68,
          initialTarget.y + dist * 0.46,
          initialTarget.z + dist * 0.72
        );
        camera.near = Math.max(0.01, radius / 100);
        camera.far = Math.max(80, radius * 40);
        camera.position.copy(initialCamPos);
        camera.updateProjectionMatrix();

        controls.target.copy(initialTarget);
        controls.minDistance = radius * 0.55;
        controls.maxDistance = radius * 7.5;
        controls.update();

        // Mount canvas into DOM slot
        canvasSlot.innerHTML = '';
        renderer.domElement.className = 'dai-glb-canvas';
        canvasSlot.appendChild(renderer.domElement);

        const stats = countSceneStats(modelRoot);
        if (statsEl) {
          statsEl.textContent = `${stats.triangles.toLocaleString()} tris · ${stats.meshes} mesh${stats.meshes === 1 ? '' : 'es'}`;
        }

        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibilityChange);
        }
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(handleResize);
          resizeObserver.observe(canvasSlot);
        }

        handleResize();
        startLoop();
      } catch (err) {
        releaseGpuResources();
        if (!disposed) {
          renderFallback(
            'Could Not Render 3D Model',
            err?.message || `Unable to load glTF 2.0 binary for "${safeTitle}".`
          );
        }
      }
    })();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    rotateBtn?.removeEventListener('click', onRotateClick);
    resetBtn?.removeEventListener('click', onResetClick);
    releaseGpuResources();
    if (wrapper.parentNode === hostEl) {
      hostEl.removeChild(wrapper);
    }
  }

  return {
    dispose,
  };
}
