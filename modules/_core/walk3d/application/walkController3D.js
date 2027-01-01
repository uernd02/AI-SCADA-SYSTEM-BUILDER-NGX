import * as THREE from 'three';
import {
  WalkObstacleScene,
  isBodyClear,
  resolveWalkDisplacement,
} from '../domain/walkCollision3D.js';
import { computeCurrentViewWalkStart } from '../domain/walkSpawn3D.js';

export const WALK_DIRECTIONS = Object.freeze([
  'forward',
  'back',
  'left',
  'right',
  'up',
  'down',
  'turnLeft',
  'turnRight',
]);

const VALID_DIRECTIONS = new Set(WALK_DIRECTIONS);

const KEY_TO_DIRECTION = Object.freeze({
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyE: 'up',
  KeyQ: 'down',
});

const MAX_PITCH = Math.PI * 0.47;
const LOOK_SENSITIVITY = 0.0032;
const MOVE_DRAG_FACTOR = 0.008;
const TURN_SPEED = 1.65; // rad/s
const TAP_DURATION = 0.14; // seconds equivalent
const SPRINT_MULTIPLIER = 2.1;
const CLICK_DRAG_THRESHOLD_PX = 5;
const MAX_STEP_DT = 0.1;
const OBSTACLE_CACHE_TTL_MS = 250;

const TEXT_INPUT_SELECTOR = 'input, textarea, [contenteditable="true"], [role="textbox"]';
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [role="textbox"]';
const DIALOG_SELECTOR = '[role="dialog"], dialog, .modal, .ds-fp-window';
const SIBLING_EDITOR_SELECTOR = '#ds2dHost, #twin2dWrap, .ds-pane-2d, .twin-2d-wrap';

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _forward = new THREE.Vector3();

/**
 * Checks whether target is a text-entry control (excludes `<select>` so Escape still exits walk).
 * @param {EventTarget | null} target
 * @returns {boolean}
 */
function isTextInputTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const el = /** @type {HTMLElement} */ (target);
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest(TEXT_INPUT_SELECTOR)) return true;
  return false;
}

/**
 * Checks whether a DOM event target is inside an editable form/text/select field.
 * @param {EventTarget | null} target
 * @returns {boolean}
 */
function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const el = /** @type {HTMLElement} */ (target);
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest(EDITABLE_SELECTOR)) return true;
  return false;
}

/**
 * Checks whether focus or target sits inside an external modal/dialog outside `scope`.
 * @param {EventTarget | null} target
 * @param {HTMLElement | null} scope
 * @returns {boolean}
 */
function isInExternalDialog(target, scope) {
  const checkEl = (el) => {
    if (!el || typeof el !== 'object' || typeof el.closest !== 'function') return false;
    const dlg = el.closest(DIALOG_SELECTOR);
    if (!dlg) return false;
    if (scope && typeof scope.contains === 'function' && scope.contains(dlg)) return false;
    return true;
  };
  if (checkEl(target)) return true;
  if (typeof document !== 'undefined' && checkEl(document.activeElement)) return true;
  return false;
}

function hasOpenExternalDialog(scope) {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
  const openEls = document.querySelectorAll('.ds-fp-window, .scrim.open, dialog[open], [role="dialog"]:not([hidden])');
  for (let i = 0; i < openEls.length; i++) {
    const el = openEls[i];
    if (!el) continue;
    if (scope && typeof scope.contains === 'function' && scope.contains(el)) continue;
    const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
    return true;
  }
  return false;
}

function isInSiblingWorkspace(target, scope) {
  const checkEl = (el) => {
    if (!el || typeof el !== 'object' || typeof el.closest !== 'function') return false;
    if (scope && typeof scope.contains === 'function' && scope.contains(el)) return false;
    if (el.closest(SIBLING_EDITOR_SELECTOR)) return true;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'CANVAS' || tag === 'SVG') return true;
    return false;
  };
  if (checkEl(target)) return true;
  if (typeof document !== 'undefined' && checkEl(document.activeElement)) return true;
  return false;
}

/**
 * Coordinates 3D first-person walkthrough camera orientation, pointer/wheel/keyboard input,
 * cached obstacle scene management, and strict BVH capsule collision resolution.
 * Pure application-layer controller: zero UI markup, zero CSS, zero app store imports.
 */
export class WalkController3D {
  /**
   * @param {{
   *   camera: THREE.PerspectiveCamera,
   *   domElement: HTMLElement,
   *   scopeElement?: HTMLElement | null,
   *   start: { position: THREE.Vector3, target: THREE.Vector3, eyeHeight?: number, floorY?: number, bodyRadius?: number, near?: number, speed?: number },
   *   getObstacleRoots?: () => (THREE.Object3D | Array<THREE.Object3D>),
   *   getFloorY?: () => number,
   *   onExit?: () => void,
   *   onBlocked?: (result: { displacement: THREE.Vector3, blocked: boolean, blockedHorizontal: boolean, blockedVertical: boolean, hitNormal: THREE.Vector3 | null }) => void,
   *   onMove?: () => void,
   *   onClick?: (event: PointerEvent) => void,
   *   wallSlide?: boolean,
   * }} options
   */
  constructor({
    camera,
    domElement,
    scopeElement = null,
    start,
    getObstacleRoots = null,
    getFloorY = null,
    onExit = null,
    onBlocked = null,
    onMove = null,
    onClick = null,
    wallSlide = true,
  }) {
    this.camera = camera;
    this.domElement = domElement;
    this.scopeElement = scopeElement || domElement || null;

    this._getObstacleRoots = typeof getObstacleRoots === 'function' ? getObstacleRoots : null;
    this._getFloorY = typeof getFloorY === 'function' ? getFloorY : null;
    this._onExit = typeof onExit === 'function' ? onExit : null;
    this._onBlocked = typeof onBlocked === 'function' ? onBlocked : null;
    this._onMove = typeof onMove === 'function' ? onMove : null;
    this._onClick = typeof onClick === 'function' ? onClick : null;

    this.eyeHeight = Number.isFinite(start?.eyeHeight) && start.eyeHeight > 0 ? start.eyeHeight : 1.65;
    this.floorY = Number.isFinite(start?.floorY) ? start.floorY : 0;
    this.bodyRadius =
      Number.isFinite(start?.bodyRadius) && start.bodyRadius > 0
        ? start.bodyRadius
        : Math.max(0.16, this.eyeHeight * 0.22);
    this.baseSpeed = Number.isFinite(start?.speed) && start.speed > 0 ? start.speed : Math.max(0.8, this.eyeHeight * 2.1);

    this.speedMultiplier = 1;
    this.mouseMode = 'look';
    this.wallSlide = wallSlide !== false;
    this.collide = true;

    this.yaw = 0;
    this.pitch = 0;

    this._keyDirs = new Set();
    this._buttonDirs = new Set();
    this._shiftHeld = false;
    this._drag = null;
    this._windowDragListenersAttached = false;
    this._lastPointerInSibling = false;
    this._disposed = false;

    this._obstacleScene = new WalkObstacleScene(
      () => (this._getObstacleRoots ? this._getObstacleRoots() : []),
      OBSTACLE_CACHE_TTL_MS
    );

    // Save/configure canvas focusability so keyboard walking works reliably in Split View
    this._modifiedTabIndex = false;
    this._prevTabIndexAttr = null;
    if (this.domElement) {
      const existingAttr = typeof this.domElement.getAttribute === 'function'
        ? this.domElement.getAttribute('tabindex')
        : null;
      if (existingAttr === null && (typeof this.domElement.tabIndex !== 'number' || this.domElement.tabIndex < 0)) {
        this._modifiedTabIndex = true;
        this._prevTabIndexAttr = existingAttr;
        this.domElement.tabIndex = -1;
      }
    }

    // Configure camera from start pose
    if (this.camera) {
      if (Number.isFinite(start?.near) && start.near > 0) {
        this.camera.near = start.near;
      }
      if ('fov' in this.camera) {
        this.camera.fov = 65;
      }
      if (start?.position) {
        this.camera.position.copy(start.position);
      }
      if (start?.target) {
        this.camera.lookAt(start.target);
      }
      if (typeof this.camera.updateProjectionMatrix === 'function') {
        this.camera.updateProjectionMatrix();
      }
      this.camera.updateMatrixWorld(true);

      _euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.yaw = _euler.y;
      this.pitch = THREE.MathUtils.clamp(_euler.x, -MAX_PITCH, MAX_PITCH);
      this._applyRotation();
    }

    // Bind event listeners
    this._handlePointerDown = this._handlePointerDown.bind(this);
    this._handlePointerMove = this._handlePointerMove.bind(this);
    this._handlePointerUp = this._handlePointerUp.bind(this);
    this._handleWindowPointerUp = this._handleWindowPointerUp.bind(this);
    this._handleLostPointerCapture = this._handleLostPointerCapture.bind(this);
    this._handleContextMenu = this._handleContextMenu.bind(this);
    this._handleWheel = this._handleWheel.bind(this);
    this._handleKeyDown = this._handleKeyDown.bind(this);
    this._handleKeyUp = this._handleKeyUp.bind(this);
    this._handleWindowPointerDownTrack = this._handleWindowPointerDownTrack.bind(this);
    this._handleBlur = this._handleBlur.bind(this);
    this._handleVisibilityChange = this._handleVisibilityChange.bind(this);

    this._attachListeners();
    this.focusCanvas();
  }

  _attachListeners() {
    if (this.domElement) {
      this.domElement.addEventListener('pointerdown', this._handlePointerDown);
      this.domElement.addEventListener('pointermove', this._handlePointerMove);
      this.domElement.addEventListener('pointerup', this._handlePointerUp);
      this.domElement.addEventListener('pointercancel', this._handlePointerUp);
      this.domElement.addEventListener('lostpointercapture', this._handleLostPointerCapture);
      this.domElement.addEventListener('contextmenu', this._handleContextMenu);
      this.domElement.addEventListener('wheel', this._handleWheel, { passive: false });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this._handleKeyDown, true);
      window.addEventListener('keyup', this._handleKeyUp, true);
      window.addEventListener('pointerdown', this._handleWindowPointerDownTrack, true);
      window.addEventListener('blur', this._handleBlur);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._handleVisibilityChange);
    }
  }

  _handleWindowPointerDownTrack(event) {
    if (this._disposed) return;
    const t = event.target;
    if (this.scopeElement && typeof this.scopeElement.contains === 'function' && this.scopeElement.contains(t)) {
      this._lastPointerInSibling = false;
    } else if (isInSiblingWorkspace(t, this.scopeElement)) {
      this._lastPointerInSibling = true;
      this._keyDirs.clear();
      this._shiftHeld = false;
    } else {
      this._lastPointerInSibling = false;
    }
  }

  _attachWindowDragListeners() {
    if (this._windowDragListenersAttached || typeof window === 'undefined') return;
    this._windowDragListenersAttached = true;
    window.addEventListener('pointerup', this._handleWindowPointerUp, false);
    window.addEventListener('pointercancel', this._handleWindowPointerUp, false);
  }

  _detachWindowDragListeners() {
    if (!this._windowDragListenersAttached || typeof window === 'undefined') return;
    this._windowDragListenersAttached = false;
    window.removeEventListener('pointerup', this._handleWindowPointerUp, false);
    window.removeEventListener('pointercancel', this._handleWindowPointerUp, false);
  }

  _endDrag(releaseCapture = true) {
    if (!this._drag) return;
    const { pointerId } = this._drag;
    this._drag = null;
    this._detachWindowDragListeners();

    if (releaseCapture) {
      try {
        if (this.domElement?.hasPointerCapture?.(pointerId)) {
          this.domElement.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore capture release errors
      }
    }
  }

  _clearInputs() {
    this._keyDirs.clear();
    this._buttonDirs.clear();
    this._shiftHeld = false;
    this._endDrag(true);
  }

  _currentFloorY() {
    if (this._getFloorY) {
      const dynamicY = this._getFloorY();
      if (Number.isFinite(dynamicY)) {
        this.floorY = dynamicY;
      }
    }
    return this.floorY;
  }

  _effectiveSpeed() {
    return this.baseSpeed * this.speedMultiplier * (this._shiftHeld ? SPRINT_MULTIPLIER : 1);
  }

  _applyRotation() {
    if (!this.camera) return;
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);
    this.camera.updateMatrixWorld(true);
  }

  _isDirectionActive(dir) {
    return this._keyDirs.has(dir) || this._buttonDirs.has(dir);
  }

  /**
   * Focuses the 3D canvas element without scrolling the page.
   */
  focusCanvas() {
    if (this._disposed || !this.domElement || typeof this.domElement.focus !== 'function') return;
    try {
      this.domElement.focus({ preventScroll: true });
    } catch {
      try {
        this.domElement.focus();
      } catch {
        // Ignore focus errors in headless environments
      }
    }
  }

  /**
   * Invalidates the cached obstacle scene so the next movement or clearance check rebuilds immediately.
   */
  invalidateObstacles() {
    this._obstacleScene.invalidate();
  }

  /**
   * Invalidates obstacle cache, refreshes dynamic floorY, and nudges the camera to the nearest
   * unobstructed point if a scene rebuild or layer toggle placed geometry onto the camera.
   * @returns {boolean} True if camera was relocated to escape an obstacle
   */
  ensureClearAfterSceneChange() {
    if (this._disposed || !this.camera) return false;
    this.invalidateObstacles();
    const floorY = this._currentFloorY();
    const geom = this._obstacleScene.getGeometry();
    const clear = isBodyClear(this.camera.position, geom, {
      eyeHeight: this.eyeHeight,
      bodyRadius: this.bodyRadius,
      floorY,
    });
    if (clear) return false;

    const roots = this._getObstacleRoots ? this._getObstacleRoots() : [];
    const safeStart = computeCurrentViewWalkStart({
      cameraPosition: this.camera.position,
      cameraTarget: this.getLookTarget(new THREE.Vector3()),
      obstacleRoots: roots,
      floorY,
      eyeHeight: this.eyeHeight,
    });

    this.camera.position.copy(safeStart.position);
    this.camera.updateMatrixWorld(true);
    this._onMove?.();
    return true;
  }

  /**
   * Single unified translation gateway used by every movement path
   * (keyboard step, HUD button tap, pointer move-drag, wheel step).
   * Always resolves strict BVH capsule collision when `this.collide` is true.
   * @param {THREE.Vector3} delta
   */
  _translate(delta) {
    if (this._disposed || !this.camera || !delta) return null;
    if (delta.lengthSq() < 1e-14) return null;

    const floorY = this._currentFloorY();
    let result;

    if (this.collide) {
      const geometry = this._obstacleScene.getGeometry();
      result = resolveWalkDisplacement(this.camera.position, delta, geometry, {
        eyeHeight: this.eyeHeight,
        floorY,
        bodyRadius: this.bodyRadius,
        wallSlide: this.wallSlide,
      });
    } else {
      const disp = delta.clone();
      const minY = floorY + this.eyeHeight;
      let blockedVertical = false;
      if (disp.y < 0 && this.camera.position.y + disp.y < minY) {
        disp.y = this.camera.position.y > minY ? minY - this.camera.position.y : 0;
        blockedVertical = true;
      }
      result = {
        displacement: disp,
        blocked: blockedVertical,
        blockedHorizontal: false,
        blockedVertical,
        hitNormal: blockedVertical ? new THREE.Vector3(0, 1, 0) : null,
      };
    }

    const moved = result.displacement.lengthSq() > 1e-14;
    if (moved) {
      this.camera.position.add(result.displacement);
      this.camera.updateMatrixWorld(true);
      this._onMove?.();
    }

    if (result.blocked) {
      this._onBlocked?.(result);
    }

    return result;
  }

  /**
   * Converts local camera-yaw-relative movement (right, up, forward) into a world delta
   * and routes it through `_translate`.
   * @param {number} rightAmount
   * @param {number} upAmount
   * @param {number} forwardAmount
   */
  moveLocal(rightAmount, upAmount, forwardAmount) {
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const dx = -sinY * forwardAmount + cosY * rightAmount;
    const dz = -cosY * forwardAmount - sinY * rightAmount;
    const dy = upAmount;
    return this._translate(new THREE.Vector3(dx, dy, dz));
  }

  // ------------------------------------------------------------------
  // Pointer, Wheel, Keyboard & Window Event Handlers
  // ------------------------------------------------------------------

  _handlePointerDown(event) {
    if (this._disposed) return;
    this.focusCanvas();
    if (this._drag !== null) return;

    let mode = null;
    if (event.button === 0) {
      mode = this.mouseMode === 'move' ? 'move' : 'look';
    } else if (event.button === 1) {
      mode = 'move';
    } else if (event.button === 2) {
      mode = 'look';
    } else {
      return;
    }

    if (event.button === 1 || event.button === 2) {
      event.preventDefault();
    }

    this._drag = {
      pointerId: event.pointerId,
      button: event.button,
      mode,
      lastX: event.clientX,
      lastY: event.clientY,
      dragDistance: 0,
    };

    this._attachWindowDragListeners();

    try {
      this.domElement?.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic events where pointer capture is unavailable
    }
  }

  _handlePointerMove(event) {
    if (this._disposed || !this._drag) return;
    if (event.pointerId !== this._drag.pointerId) return;

    // Stuck-drag guard: if mouse button was released outside viewport without firing pointerup
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      this._endDrag(true);
      return;
    }

    const dx = event.clientX - this._drag.lastX;
    const dy = event.clientY - this._drag.lastY;
    this._drag.lastX = event.clientX;
    this._drag.lastY = event.clientY;
    this._drag.dragDistance += Math.hypot(dx, dy);

    if (dx === 0 && dy === 0) return;

    if (this._drag.mode === 'look') {
      this.yaw -= dx * LOOK_SENSITIVITY;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * LOOK_SENSITIVITY, -MAX_PITCH, MAX_PITCH);
      this._applyRotation();
      this._onMove?.();
    } else if (this._drag.mode === 'move') {
      const scale = this._effectiveSpeed() * MOVE_DRAG_FACTOR;
      let rightStep = dx * scale;
      let fwdStep = -dy * scale;
      // Clamp per-event Move-drag delta so extreme mouse spikes cannot jump excessively
      const maxDragStep = Math.max(0.8, this.eyeHeight * 0.5);
      const stepMag = Math.hypot(rightStep, fwdStep);
      if (stepMag > maxDragStep) {
        const k = maxDragStep / stepMag;
        rightStep *= k;
        fwdStep *= k;
      }
      this.moveLocal(rightStep, 0, fwdStep);
    }
  }

  _handlePointerUp(event) {
    if (!this._drag) return;
    if (event.pointerId !== this._drag.pointerId) return;

    const { button, dragDistance } = this._drag;
    this._endDrag(true);

    if (
      !this._disposed &&
      event.type === 'pointerup' &&
      button === 0 &&
      dragDistance < CLICK_DRAG_THRESHOLD_PX
    ) {
      this._onClick?.(event);
    }
  }

  _handleWindowPointerUp(event) {
    if (!this._drag) return;
    if (event.pointerId !== undefined && event.pointerId !== this._drag.pointerId) return;
    this._endDrag(true);
  }

  _handleLostPointerCapture() {
    this._endDrag(false);
  }

  _handleContextMenu(event) {
    if (this._disposed) return;
    event.preventDefault();
  }

  _handleWheel(event) {
    if (this._disposed) return;
    event.preventDefault();

    let raw = event.deltaY;
    if (event.deltaMode === 1) raw *= 32; // DOM_DELTA_LINE
    else if (event.deltaMode === 2) raw *= 400; // DOM_DELTA_PAGE

    const notches = THREE.MathUtils.clamp(-raw / 120, -2, 2);
    if (Math.abs(notches) < 1e-4) return;

    const maxWheelStep = Math.max(1.5, this.eyeHeight * 1.1);
    const stepDist = THREE.MathUtils.clamp(
      notches * this._effectiveSpeed() * 0.35,
      -maxWheelStep,
      maxWheelStep
    );
    if (event.shiftKey) {
      this.moveLocal(stepDist, 0, 0);
    } else {
      this.moveLocal(0, 0, stepDist);
    }
  }

  _handleKeyDown(event) {
    if (this._disposed) return;

    // 0. Never hijack Escape or keys from open external modals/dialogs (e.g. Live Faceplate)
    if (isInExternalDialog(event.target, this.scopeElement)) return;

    // 1. Handle Escape FIRST whenever target is NOT a text input and no external dialog is open
    if (event.code === 'Escape') {
      if (isTextInputTarget(event.target)) return;
      if (hasOpenExternalDialog(this.scopeElement)) return;
      const targetEl = /** @type {HTMLElement | null} */ (event.target);
      if (
        targetEl &&
        typeof targetEl.tagName === 'string' &&
        targetEl.tagName.toUpperCase() === 'SELECT' &&
        this.scopeElement &&
        typeof this.scopeElement.contains === 'function' &&
        this.scopeElement.contains(targetEl)
      ) {
        targetEl.blur?.();
      }
      event.preventDefault();
      event.stopPropagation();
      this._clearInputs();
      this._onExit?.();
      return;
    }

    // 2. For movement & delete-guard keys, ignore editable inputs and sibling 2D panes in Split View
    if (isEditableTarget(event.target)) return;
    if (this._lastPointerInSibling || isInSiblingWorkspace(event.target, this.scopeElement)) return;

    if (event.code === 'Delete' || event.code === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      this._shiftHeld = true;
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    this._shiftHeld = Boolean(event.shiftKey);

    const dir = KEY_TO_DIRECTION[event.code];
    if (dir) {
      event.preventDefault();
      event.stopPropagation();
      this._keyDirs.add(dir);
    }
  }

  _handleKeyUp(event) {
    if (this._disposed) return;
    if (event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      this._shiftHeld = false;
      return;
    }
    const dir = KEY_TO_DIRECTION[event.code];
    if (dir) {
      this._keyDirs.delete(dir);
    }
  }

  _handleBlur() {
    this._clearInputs();
  }

  _handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) {
      this._clearInputs();
    }
  }

  // ------------------------------------------------------------------
  // Public Control API
  // ------------------------------------------------------------------

  /**
   * Sets or releases a directional movement/turn button (e.g. from HUD pads).
   * @param {string} dir One of WALK_DIRECTIONS
   * @param {boolean} pressed
   */
  setButton(dir, pressed) {
    if (this._disposed || !VALID_DIRECTIONS.has(dir)) return;
    if (pressed) {
      this._buttonDirs.add(dir);
    } else {
      this._buttonDirs.delete(dir);
    }
  }

  /**
   * Executes a single discrete movement or turn step in the specified direction.
   * @param {string} dir One of WALK_DIRECTIONS
   */
  tap(dir) {
    if (this._disposed || !VALID_DIRECTIONS.has(dir)) return;

    if (dir === 'turnLeft') {
      this.yaw += TURN_SPEED * TAP_DURATION;
      this._applyRotation();
      this._onMove?.();
      return;
    }
    if (dir === 'turnRight') {
      this.yaw -= TURN_SPEED * TAP_DURATION;
      this._applyRotation();
      this._onMove?.();
      return;
    }

    const dist = this._effectiveSpeed() * TAP_DURATION;
    if (dir === 'forward') this.moveLocal(0, 0, dist);
    else if (dir === 'back') this.moveLocal(0, 0, -dist);
    else if (dir === 'right') this.moveLocal(dist, 0, 0);
    else if (dir === 'left') this.moveLocal(-dist, 0, 0);
    else if (dir === 'up') this.moveLocal(0, dist, 0);
    else if (dir === 'down') this.moveLocal(0, -dist, 0);
  }

  /**
   * Advances continuous walk movement and rotation by `dtSeconds`.
   * Normalizes full 3D velocity (including W+E diagonal) to 1x speed.
   * @param {number} dtSeconds
   * @returns {boolean} True if camera position or orientation changed
   */
  step(dtSeconds) {
    if (this._disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) return false;
    const dt = Math.min(dtSeconds, MAX_STEP_DT);

    let rotated = false;
    const turn =
      (this._isDirectionActive('turnLeft') ? 1 : 0) -
      (this._isDirectionActive('turnRight') ? 1 : 0);
    if (turn !== 0) {
      this.yaw += turn * TURN_SPEED * dt;
      this._applyRotation();
      rotated = true;
    }

    let fwd =
      (this._isDirectionActive('forward') ? 1 : 0) -
      (this._isDirectionActive('back') ? 1 : 0);
    let strafe =
      (this._isDirectionActive('right') ? 1 : 0) -
      (this._isDirectionActive('left') ? 1 : 0);
    let vert =
      (this._isDirectionActive('up') ? 1 : 0) -
      (this._isDirectionActive('down') ? 1 : 0);

    // Normalize 3D diagonal velocity so W+E moves at 1x speed, not 1.414x
    const mag3D = Math.hypot(fwd, strafe, vert);
    if (mag3D > 1) {
      fwd /= mag3D;
      strafe /= mag3D;
      vert /= mag3D;
    }

    let translated = false;
    if (fwd !== 0 || strafe !== 0 || vert !== 0) {
      const dist = this._effectiveSpeed() * dt;
      const res = this.moveLocal(strafe * dist, vert * dist, fwd * dist);
      translated = Boolean(res && res.displacement.lengthSq() > 1e-14);
    }

    if (rotated && !translated) {
      this._onMove?.();
    }

    return rotated || translated;
  }

  /**
   * Computes a world-space point along the current camera look direction.
   * @param {THREE.Vector3} [targetVec=new THREE.Vector3()]
   * @param {number} [distance=5]
   * @returns {THREE.Vector3}
   */
  getLookTarget(targetVec = new THREE.Vector3(), distance = 5) {
    if (!this.camera) return targetVec;
    _forward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    return targetVec.copy(this.camera.position).addScaledVector(_forward, distance);
  }

  setSpeedMultiplier(v) {
    if (!Number.isFinite(v)) return;
    this.speedMultiplier = THREE.MathUtils.clamp(v, 0.1, 10);
  }

  setMouseMode(mode) {
    if (mode === 'look' || mode === 'move') {
      this.mouseMode = mode;
    }
  }

  setWallSlide(v) {
    this.wallSlide = Boolean(v);
  }

  /**
   * Detaches all DOM/window/document event listeners, restores tabIndex, and clears active inputs.
   */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._clearInputs();
    this._obstacleScene.invalidate();

    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this._handlePointerDown);
      this.domElement.removeEventListener('pointermove', this._handlePointerMove);
      this.domElement.removeEventListener('pointerup', this._handlePointerUp);
      this.domElement.removeEventListener('pointercancel', this._handlePointerUp);
      this.domElement.removeEventListener('lostpointercapture', this._handleLostPointerCapture);
      this.domElement.removeEventListener('contextmenu', this._handleContextMenu);
      this.domElement.removeEventListener('wheel', this._handleWheel);
      if (this._modifiedTabIndex && typeof this.domElement.removeAttribute === 'function') {
        if (this._prevTabIndexAttr === null) {
          this.domElement.removeAttribute('tabindex');
        } else {
          this.domElement.setAttribute('tabindex', this._prevTabIndexAttr);
        }
      }
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._handleKeyDown, true);
      window.removeEventListener('keyup', this._handleKeyUp, true);
      window.removeEventListener('pointerdown', this._handleWindowPointerDownTrack, true);
      window.removeEventListener('blur', this._handleBlur);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._handleVisibilityChange);
    }
  }
}
