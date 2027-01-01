// Thin Viewport Adapter gluing WalkController3D + walkSpawn3D + walkControlsUi to any Three.js viewport.
// Zero app store imports; communicates exclusively through plain callbacks.

import {
  computePlantWalkStart,
  computeCurrentViewWalkStart,
} from '../domain/walkSpawn3D.js';
import { WalkController3D } from '../application/walkController3D.js';
import { createWalkControlsUi } from '../presentation/walkControlsUi.js';

/**
 * Connects first-person plant walkthrough controls, obstacle collision, and HUD UI
 * to any Three.js perspective viewport.
 *
 * @param {{
 *   hostEl: HTMLElement,
 *   scopeEl?: HTMLElement | null,
 *   wrapEl?: HTMLElement | null,
 *   labelEl?: HTMLElement | null,
 *   canvasEl: HTMLElement,
 *   camera: any,
 *   controls?: any,
 *   transformControls?: any,
 *   getPlantRoots?: () => Array<any>,
 *   getObstacleRoots?: () => Array<any>,
 *   getPreferredRoot?: () => any,
 *   getFloorY?: () => number,
 *   onEnterWalk?: (info: { mode: string, start: object }) => void,
 *   onExitWalk?: () => void,
 *   onCameraMoved?: () => void,
 *   onClickInWalk?: (event: PointerEvent) => void,
 * }} options
 */
export function createThreeViewportWalkAdapter({
  hostEl,
  scopeEl = null,
  wrapEl = null,
  labelEl = null,
  canvasEl,
  camera,
  controls = null,
  transformControls = null,
  getPlantRoots = null,
  getObstacleRoots = null,
  getPreferredRoot = null,
  getFloorY = null,
  onEnterWalk = null,
  onExitWalk = null,
  onCameraMoved = null,
  onClickInWalk = null,
} = {}) {
  let controller = null;
  let ui = null;
  let savedCamera = null;
  let hostPositionPatched = false;
  let prevHostInlinePosition = '';
  let labelStylesPatched = false;
  let prevLabelPointerEvents = '';
  let prevLabelZIndex = '';
  let disposed = false;

  function resolveFloorY() {
    if (typeof getFloorY !== 'function') return 0;
    const v = Number(getFloorY());
    return Number.isFinite(v) ? v : 0;
  }

  function resolveRoots(fn) {
    if (typeof fn !== 'function') return [];
    const res = fn();
    if (!res) return [];
    return Array.isArray(res) ? res.filter(Boolean) : [res];
  }

  function restoreHostPosition() {
    if (!hostPositionPatched || !hostEl) return;
    hostEl.style.position = prevHostInlinePosition;
    hostPositionPatched = false;
    prevHostInlinePosition = '';
  }

  function patchLabelLayer() {
    if (!labelEl || labelStylesPatched) return;
    prevLabelPointerEvents = labelEl.style.pointerEvents || '';
    prevLabelZIndex = labelEl.style.zIndex || '';
    labelEl.style.pointerEvents = 'none';
    labelEl.style.zIndex = '2';
    labelStylesPatched = true;
  }

  function restoreLabelLayer() {
    if (!labelStylesPatched || !labelEl) return;
    labelEl.style.pointerEvents = prevLabelPointerEvents;
    labelEl.style.zIndex = prevLabelZIndex;
    labelStylesPatched = false;
    prevLabelPointerEvents = '';
    prevLabelZIndex = '';
  }

  function clearActiveWalkClasses() {
    if (hostEl) {
      hostEl.classList.remove('walk3d-active');
      restoreHostPosition();
    }
    if (wrapEl && wrapEl !== hostEl) {
      wrapEl.classList.remove('walk3d-active');
    }
    restoreLabelLayer();
  }

  function blurActiveButtonOrToolbar() {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!active || active === canvasEl || typeof active.blur !== 'function') return;
    const tag = String(active.tagName || '').toUpperCase();
    if (
      tag === 'BUTTON' ||
      tag === 'SELECT' ||
      active.closest?.('.ds-viewport-head, .ds-toolbar, .twin-3d-hud, .seg-group')
    ) {
      active.blur();
    }
  }

  function tearDownWalkSession() {
    const activeUi = ui;
    const activeController = controller;
    ui = null;
    controller = null;

    if (activeUi) {
      try {
        activeUi.dispose();
      } catch {
        // Ignore teardown errors
      }
    }
    if (activeController) {
      try {
        activeController.dispose();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  function enterWithStart(start) {
    if (disposed || !start || !camera || !canvasEl || !hostEl) return null;

    const prevMouseMode = controller?.mouseMode || null;
    const prevSpeedMultiplier = controller?.speedMultiplier ?? null;

    // Save camera state ONLY if not already walking (Walk View -> Enter Plant still restores Orbit view)
    if (!savedCamera) {
      savedCamera = {
        position: camera.position.clone(),
        fov: 'fov' in camera ? camera.fov : null,
        near: camera.near,
        target: controls?.target ? controls.target.clone() : null,
      };
    } else {
      // Tear down previous active walk controller & UI before replacing
      tearDownWalkSession();
    }

    if (controls) {
      controls.enabled = false;
    }

    if (transformControls) {
      try {
        transformControls.detach?.();
      } catch {
        // Ignore detach errors
      }
      transformControls.enabled = false;
    }

    blurActiveButtonOrToolbar();

    hostEl.classList.add('walk3d-active');
    if (wrapEl && wrapEl !== hostEl) {
      wrapEl.classList.add('walk3d-active');
    }
    patchLabelLayer();

    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const computedPos = window.getComputedStyle(hostEl).position;
      if (computedPos === 'static') {
        prevHostInlinePosition = hostEl.style.position || '';
        hostEl.style.position = 'relative';
        hostPositionPatched = true;
      }
    }

    controller = new WalkController3D({
      camera,
      domElement: canvasEl,
      scopeElement: scopeEl || hostEl,
      start,
      getObstacleRoots: () => resolveRoots(getObstacleRoots),
      getFloorY: () => resolveFloorY(),
      wallSlide: true,
      onExit: () => exitWalk(true),
      onBlocked: (info) => {
        ui?.showBlocked?.(info);
      },
      onMove: () => {
        onCameraMoved?.();
      },
      onClick: (ev) => {
        onClickInWalk?.(ev);
      },
    });

    if (prevMouseMode) controller.setMouseMode(prevMouseMode);
    if (Number.isFinite(prevSpeedMultiplier)) controller.setSpeedMultiplier(prevSpeedMultiplier);

    ui = createWalkControlsUi({
      hostEl,
      controller,
      onExit: () => exitWalk(true),
    });

    controller.focusCanvas?.();

    onCameraMoved?.();
    onEnterWalk?.({ mode: start.mode, start });
    return { mode: start.mode, start };
  }

  function enterPlant() {
    if (disposed || !camera || !canvasEl || !hostEl) return null;
    const plantRoots = resolveRoots(getPlantRoots);
    const obstacleRoots = resolveRoots(getObstacleRoots);
    const preferredRoot = typeof getPreferredRoot === 'function' ? getPreferredRoot() : null;
    const floorY = resolveFloorY();

    const start = computePlantWalkStart({
      plantRoots: plantRoots.length > 0 ? plantRoots : obstacleRoots,
      obstacleRoots: obstacleRoots.length > 0 ? obstacleRoots : plantRoots,
      floorY,
      preferredRoot: preferredRoot || null,
    });
    return enterWithStart(start);
  }

  function startWalkView() {
    if (disposed || !camera || !canvasEl || !hostEl) return null;
    const obstacleRoots = resolveRoots(getObstacleRoots);
    const floorY = resolveFloorY();
    const cameraTarget = controller
      ? controller.getLookTarget()
      : (controls?.target ? controls.target : null);

    const start = computeCurrentViewWalkStart({
      cameraPosition: camera.position,
      cameraTarget,
      obstacleRoots,
      floorY,
    });
    return enterWithStart(start);
  }

  function exitWalk(restoreCamera = true) {
    if (!controller && !ui) return false;

    tearDownWalkSession();
    clearActiveWalkClasses();

    const snap = savedCamera;
    savedCamera = null;

    if (snap && camera) {
      if (snap.fov !== null && 'fov' in camera) {
        camera.fov = snap.fov;
      }
      if (Number.isFinite(snap.near) && snap.near > 0) {
        camera.near = snap.near;
      }
      if (restoreCamera && snap.position) {
        camera.position.copy(snap.position);
      }
      camera.updateProjectionMatrix?.();
      camera.updateMatrixWorld?.(true);

      if (restoreCamera && controls?.target && snap.target) {
        controls.target.copy(snap.target);
      }
    }

    if (controls) {
      controls.enabled = true;
      if (restoreCamera) {
        controls.update?.();
      }
    }

    if (transformControls) {
      transformControls.enabled = true;
    }

    onCameraMoved?.();
    onExitWalk?.();
    return true;
  }

  function toggleWalk() {
    if (isWalking()) {
      return exitWalk(true);
    }
    return startWalkView();
  }

  function isWalking() {
    return Boolean(controller && !disposed);
  }

  function step(dtSeconds) {
    if (!controller || disposed) return false;
    controller.step(dtSeconds);
    return true;
  }

  function notifySceneChanged() {
    if (!controller || disposed) return false;
    controller.invalidateObstacles?.();
    const adjusted = controller.ensureClearAfterSceneChange?.();
    onCameraMoved?.();
    return Boolean(adjusted);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    tearDownWalkSession();
    savedCamera = null;
    try {
      clearActiveWalkClasses();
    } catch {
      // Ignore DOM cleanup errors on unmounted nodes
    }
  }

  return {
    enterPlant,
    startWalkView,
    exitWalk,
    toggleWalk,
    isWalking,
    step,
    notifySceneChanged,
    dispose,
  };
}
