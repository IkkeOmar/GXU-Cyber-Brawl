import type { InputState, Vec2 } from '../types';

export interface AbilityPadElements {
  attackEl: HTMLElement;
  superEl: HTMLElement;
  flashEl: HTMLElement;
  /** Optional gadget button (mobile). Desktop uses the Q/G keys. */
  gadgetEl?: HTMLElement;
  /** Optional Dead Circuit interact button (mobile). Desktop uses B, gamepad uses Y. */
  interactEl?: HTMLElement;
}

export interface InputManagerOptions {
  rootElement: HTMLElement;
  getCanvasElement: () => HTMLElement | null;
  screenToWorld: (sx: number, sy: number) => Vec2;
  onToggleDebug: () => void;
  onTogglePause?: () => void;
}

interface ActiveDrag {
  pointerId: number;
  kind: 'move' | 'attack' | 'super';
  originX: number;
  originY: number;
  currentX: number;
  currentY: number;
  moved: boolean;
}

const MOVE_MAX_RADIUS = 52;
const MOVE_DEADZONE = 0.12;
const AIM_DRAG_THRESHOLD = 12;
const AIM_MAX_RADIUS = 48;

export class InputManager {
  private readonly rootElement: HTMLElement;
  private readonly getCanvasElement: () => HTMLElement | null;
  private readonly screenToWorld: (sx: number, sy: number) => Vec2;
  private readonly onToggleDebug: () => void;
  private readonly onTogglePause?: () => void;

  private active = false;
  private touchMode = false;
  private forcedTouch = false;

  // Desktop keyboard state
  private readonly keysDown = new Set<string>();

  // Desktop mouse state
  private mouseClientX = 0;
  private mouseClientY = 0;
  private mouseEverMoved = false;
  private mouseMovedSinceFire = false;
  private lastFireMouseX = 0;
  private lastFireMouseY = 0;
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private desktopLastAimAngle = -Math.PI / 2;

  // One-shot edge triggers (consumed in sample())
  private queuedAttackJustPressed = false;
  private queuedSuperJustPressed = false;
  private queuedFlashJustPressed = false;
  private queuedGadgetJustPressed = false;
  private queuedInteractJustPressed = false;
  private queuedAutoAim = false;
  private queuedAimAngle: number | null = null;
  private queuedAimRatio = 1;

  // Touch twin-stick state
  private moveDrag: ActiveDrag | null = null;
  private aimDrag: ActiveDrag | null = null;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchAimAngle = -Math.PI / 2;
  private touchAimRatio = 1;

  // DOM elements for virtual move pad & right-stick drag knobs
  private touchOverlayEl: HTMLDivElement;
  private moveZoneEl: HTMLDivElement;
  private moveBaseEl: HTMLDivElement;
  private moveKnobEl: HTMLDivElement;
  private attackKnobEl: HTMLDivElement;
  private superKnobEl: HTMLDivElement;

  private boundPads: AbilityPadElements | null = null;
  private padCleanup: (() => void) | null = null;

  // HTML5 Gamepad state
  private gamepadConnected = false;
  private gamepadName = '';
  private gamepadAimAngle = -Math.PI / 2;
  private gamepadAiming = false;
  private prevGpAttack = false;
  private prevGpSuper = false;
  private prevGpFlash = false;
  private prevGpGadget = false;
  private prevGpInteract = false;
  private prevGpPause = false;
  private touchInteractDown = false;

  constructor(options: InputManagerOptions) {
    this.rootElement = options.rootElement;
    this.getCanvasElement = options.getCanvasElement;
    this.screenToWorld = options.screenToWorld;
    this.onToggleDebug = options.onToggleDebug;
    this.onTogglePause = options.onTogglePause;

    // Build virtual touch move joystick + aim knobs
    this.touchOverlayEl = document.createElement('div');
    this.touchOverlayEl.className = 'touch-hud hidden';

    this.moveZoneEl = document.createElement('div');
    this.moveZoneEl.className = 'touch-move-zone';

    this.moveBaseEl = document.createElement('div');
    this.moveBaseEl.className = 'touch-stick-base';

    this.moveKnobEl = document.createElement('div');
    this.moveKnobEl.className = 'touch-stick-knob';
    this.moveBaseEl.appendChild(this.moveKnobEl);
    this.moveZoneEl.appendChild(this.moveBaseEl);
    this.touchOverlayEl.appendChild(this.moveZoneEl);

    this.attackKnobEl = document.createElement('div');
    this.attackKnobEl.className = 'pad-aim-knob pad-aim-knob--attack hidden';

    this.superKnobEl = document.createElement('div');
    this.superKnobEl.className = 'pad-aim-knob pad-aim-knob--super hidden';

    this.rootElement.appendChild(this.touchOverlayEl);

    this.detectTouchMode();
    this.attachGlobalListeners();
  }

  public isTouchMode(): boolean {
    return this.touchMode;
  }

  public isGamepadConnected(): boolean {
    return this.gamepadConnected;
  }

  public getGamepadName(): string {
    return this.gamepadName;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.reset();
    }
    this.syncTouchVisibility();
  }

  public reset(): void {
    this.keysDown.clear();
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
    this.queuedAttackJustPressed = false;
    this.queuedSuperJustPressed = false;
    this.queuedFlashJustPressed = false;
    this.queuedGadgetJustPressed = false;
    this.queuedInteractJustPressed = false;
    this.touchInteractDown = false;
    this.queuedAutoAim = false;
    this.queuedAimAngle = null;
    this.queuedAimRatio = 1;
    this.moveDrag = null;
    this.aimDrag = null;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimRatio = 1;
    this.resetMoveStickVisual();
    this.hideAimKnobs();
  }

  public bindAbilityPads(pads: AbilityPadElements): void {
    if (this.padCleanup) {
      this.padCleanup();
      this.padCleanup = null;
    }
    this.boundPads = pads;

    pads.attackEl.style.touchAction = 'none';
    pads.superEl.style.touchAction = 'none';
    pads.flashEl.style.touchAction = 'none';
    if (pads.gadgetEl) {
      pads.gadgetEl.style.touchAction = 'none';
    }
    if (pads.interactEl) {
      pads.interactEl.style.touchAction = 'none';
    }
    pads.attackEl.appendChild(this.attackKnobEl);
    pads.superEl.appendChild(this.superKnobEl);

    const onAttackDown = (e: PointerEvent): void => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.pointerType === 'touch') {
        this.enableTouchFromGesture();
      }
      if (this.aimDrag) return;

      try {
        pads.attackEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unsupported
      }

      const rect = pads.attackEl.getBoundingClientRect();
      this.aimDrag = {
        pointerId: e.pointerId,
        kind: 'attack',
        originX: rect.left + rect.width * 0.5,
        originY: rect.top + rect.height * 0.5,
        currentX: e.clientX,
        currentY: e.clientY,
        moved: false,
      };
      this.updateAimKnobVisual(this.attackKnobEl, 0, 0, true);
    };

    const onSuperDown = (e: PointerEvent): void => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.pointerType === 'touch') {
        this.enableTouchFromGesture();
      }
      if (this.aimDrag) return;

      try {
        pads.superEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      const rect = pads.superEl.getBoundingClientRect();
      this.aimDrag = {
        pointerId: e.pointerId,
        kind: 'super',
        originX: rect.left + rect.width * 0.5,
        originY: rect.top + rect.height * 0.5,
        currentX: e.clientX,
        currentY: e.clientY,
        moved: false,
      };
      this.updateAimKnobVisual(this.superKnobEl, 0, 0, true);
    };

    const onFlashDown = (e: PointerEvent): void => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.pointerType === 'touch') {
        this.enableTouchFromGesture();
      }
      this.queuedFlashJustPressed = true;
    };

    const onGadgetDown = (e: PointerEvent): void => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.pointerType === 'touch') {
        this.enableTouchFromGesture();
      }
      this.queuedGadgetJustPressed = true;
    };

    const onInteractDown = (e: PointerEvent): void => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.pointerType === 'touch') {
        this.enableTouchFromGesture();
      }
      this.touchInteractDown = true;
      this.queuedInteractJustPressed = true;
    };

    const onInteractUp = (e: PointerEvent): void => {
      e.preventDefault();
      this.touchInteractDown = false;
    };

    const onPadMove = (e: PointerEvent): void => {
      if (!this.aimDrag || e.pointerId !== this.aimDrag.pointerId) return;
      e.preventDefault();
      this.aimDrag.currentX = e.clientX;
      this.aimDrag.currentY = e.clientY;
      const dx = e.clientX - this.aimDrag.originX;
      const dy = e.clientY - this.aimDrag.originY;
      const dist = Math.hypot(dx, dy);
      if (dist > AIM_DRAG_THRESHOLD) {
        this.aimDrag.moved = true;
        this.touchAimAngle = Math.atan2(dy, dx);
        this.touchAimRatio = Math.max(0.15, Math.min(1, dist / AIM_MAX_RADIUS));
      }
      const clampedDist = Math.min(dist, AIM_MAX_RADIUS);
      const angle = Math.atan2(dy, dx);
      const kx = Math.cos(angle) * clampedDist;
      const ky = Math.sin(angle) * clampedDist;
      const knob =
        this.aimDrag.kind === 'attack' ? this.attackKnobEl : this.superKnobEl;
      this.updateAimKnobVisual(knob, kx, ky, true);
    };

    const onPadUp = (e: PointerEvent): void => {
      if (!this.aimDrag || e.pointerId !== this.aimDrag.pointerId) return;
      e.preventDefault();
      const drag = this.aimDrag;
      this.aimDrag = null;
      this.hideAimKnobs();

      const dx = e.clientX - drag.originX;
      const dy = e.clientY - drag.originY;
      const dist = Math.hypot(dx, dy);
      const isManualAim = drag.moved || dist > AIM_DRAG_THRESHOLD;
      const fireAngle = isManualAim ? Math.atan2(dy, dx) : null;
      const fireRatio = isManualAim
        ? Math.max(0.15, Math.min(1, dist / AIM_MAX_RADIUS))
        : 1;

      if (drag.kind === 'attack') {
        this.queuedAttackJustPressed = true;
        this.queuedAutoAim = !isManualAim;
        this.queuedAimAngle = fireAngle;
        this.queuedAimRatio = fireRatio;
      } else {
        this.queuedSuperJustPressed = true;
        this.queuedAutoAim = !isManualAim;
        this.queuedAimAngle = fireAngle;
        this.queuedAimRatio = fireRatio;
      }
    };

    pads.attackEl.addEventListener('pointerdown', onAttackDown);
    pads.superEl.addEventListener('pointerdown', onSuperDown);
    pads.flashEl.addEventListener('pointerdown', onFlashDown);
    pads.gadgetEl?.addEventListener('pointerdown', onGadgetDown);
    pads.interactEl?.addEventListener('pointerdown', onInteractDown);
    pads.interactEl?.addEventListener('pointerup', onInteractUp);
    pads.interactEl?.addEventListener('pointercancel', onInteractUp);
    pads.interactEl?.addEventListener('pointerleave', onInteractUp);
    window.addEventListener('pointermove', onPadMove, { passive: false });
    window.addEventListener('pointerup', onPadUp, { passive: false });
    window.addEventListener('pointercancel', onPadUp, { passive: false });

    this.padCleanup = () => {
      pads.attackEl.removeEventListener('pointerdown', onAttackDown);
      pads.superEl.removeEventListener('pointerdown', onSuperDown);
      pads.flashEl.removeEventListener('pointerdown', onFlashDown);
      pads.gadgetEl?.removeEventListener('pointerdown', onGadgetDown);
      pads.interactEl?.removeEventListener('pointerdown', onInteractDown);
      pads.interactEl?.removeEventListener('pointerup', onInteractUp);
      pads.interactEl?.removeEventListener('pointercancel', onInteractUp);
      pads.interactEl?.removeEventListener('pointerleave', onInteractUp);
      window.removeEventListener('pointermove', onPadMove);
      window.removeEventListener('pointerup', onPadUp);
      window.removeEventListener('pointercancel', onPadUp);
    };
  }

  public sample(playerWorldPos: Vec2 | null, consumeEdges = true): InputState {
    // 0. Poll HTML5 Gamepad (if connected)
    const gp = this.pollGamepad(consumeEdges);

    // 1. Compute movement vector (keyboard + touch move stick + gamepad left stick)
    let moveX = this.touchMoveX + gp.moveX;
    let moveY = this.touchMoveY + gp.moveY;

    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) moveX -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) moveX += 1;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) moveY -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) moveY += 1;

    const moveMag = Math.hypot(moveX, moveY);
    if (moveMag > 1) {
      moveX /= moveMag;
      moveY /= moveMag;
    }

    // 2. Compute aim vector & angle
    let aimAngle = this.desktopLastAimAngle;
    let aimX = Math.cos(aimAngle);
    let aimY = Math.sin(aimAngle);
    let isAiming = false;

    if (this.aimDrag) {
      isAiming = this.aimDrag.moved;
      if (this.aimDrag.moved) {
        aimAngle = this.touchAimAngle;
        aimX = Math.cos(aimAngle) * this.touchAimRatio;
        aimY = Math.sin(aimAngle) * this.touchAimRatio;
      }
    } else if (this.queuedAimAngle !== null) {
      aimAngle = this.queuedAimAngle;
      aimX = Math.cos(aimAngle) * this.queuedAimRatio;
      aimY = Math.sin(aimAngle) * this.queuedAimRatio;
      isAiming = !this.queuedAutoAim;
    } else if (gp.active && gp.isAiming) {
      aimAngle = gp.aimAngle;
      aimX = Math.cos(aimAngle) * gp.aimMag;
      aimY = Math.sin(aimAngle) * gp.aimMag;
      this.desktopLastAimAngle = aimAngle;
      isAiming = true;
    } else if (!this.touchMode && this.mouseEverMoved && playerWorldPos) {
      const canvas = this.getCanvasElement();
      const rect = canvas?.getBoundingClientRect();
      const sx = rect ? this.mouseClientX - rect.left : this.mouseClientX;
      const sy = rect ? this.mouseClientY - rect.top : this.mouseClientY;
      const worldAim = this.screenToWorld(sx, sy);
      const dx = worldAim.x - playerWorldPos.x;
      const dy = worldAim.y - playerWorldPos.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1.5) {
        aimAngle = Math.atan2(dy, dx);
        aimX = dx;
        aimY = dy;
        this.desktopLastAimAngle = aimAngle;
      } else {
        aimX = Math.cos(aimAngle) * 2;
        aimY = Math.sin(aimAngle) * 2;
      }
      isAiming = true;
    } else if (moveMag > 0.2 && (!this.mouseEverMoved || gp.active)) {
      aimAngle = Math.atan2(moveY, moveX);
      aimX = Math.cos(aimAngle);
      aimY = Math.sin(aimAngle);
      this.desktopLastAimAngle = aimAngle;
    }

    // 3. Consume one-shot action edges only on simulation ticks
    const attackJustPressed = consumeEdges
      ? this.queuedAttackJustPressed || gp.attackJustPressed
      : false;
    const superJustPressed = consumeEdges
      ? this.queuedSuperJustPressed || gp.superJustPressed
      : false;
    const flashJustPressed = consumeEdges
      ? this.queuedFlashJustPressed || gp.flashJustPressed
      : false;
    const gadgetJustPressed = consumeEdges
      ? this.queuedGadgetJustPressed || gp.gadgetJustPressed
      : false;
    const interactJustPressed = consumeEdges
      ? this.queuedInteractJustPressed || gp.interactJustPressed
      : false;
    const autoAim = consumeEdges
      ? this.queuedAutoAim || (gp.active && !gp.isAiming && (gp.attackJustPressed || gp.superJustPressed))
      : false;

    if (consumeEdges) {
      this.queuedAttackJustPressed = false;
      this.queuedSuperJustPressed = false;
      this.queuedFlashJustPressed = false;
      this.queuedGadgetJustPressed = false;
      this.queuedInteractJustPressed = false;
      this.queuedAutoAim = false;
      this.queuedAimAngle = null;
      this.queuedAimRatio = 1;
    }

    return {
      moveX,
      moveY,
      aimX,
      aimY,
      aimAngle,
      isAiming,
      attackPressed:
        this.mouseLeftDown ||
        this.aimDrag?.kind === 'attack' ||
        gp.attackPressed,
      attackJustPressed,
      superPressed:
        this.mouseRightDown ||
        this.keysDown.has('KeyE') ||
        this.aimDrag?.kind === 'super' ||
        gp.superPressed,
      superJustPressed,
      flashJustPressed,
      gadgetJustPressed,
      interactPressed:
        this.keysDown.has('KeyB') ||
        this.touchInteractDown ||
        gp.interactPressed,
      interactJustPressed,
      autoAim,
    };
  }

  private pollGamepad(consumeEdges: boolean): {
    active: boolean;
    moveX: number;
    moveY: number;
    aimAngle: number;
    aimMag: number;
    isAiming: boolean;
    attackPressed: boolean;
    attackJustPressed: boolean;
    superPressed: boolean;
    superJustPressed: boolean;
    flashJustPressed: boolean;
    gadgetJustPressed: boolean;
    interactPressed: boolean;
    interactJustPressed: boolean;
  } {
    const empty = {
      active: false,
      moveX: 0,
      moveY: 0,
      aimAngle: this.gamepadAimAngle,
      aimMag: 1,
      isAiming: false,
      attackPressed: false,
      attackJustPressed: false,
      superPressed: false,
      superJustPressed: false,
      flashJustPressed: false,
      gadgetJustPressed: false,
      interactPressed: false,
      interactJustPressed: false,
    };
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return empty;
    }
    const pads = navigator.getGamepads();
    let pad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const candidate = pads[i];
      if (candidate && candidate.connected) {
        pad = candidate;
        break;
      }
    }
    if (!pad) {
      if (this.gamepadConnected) {
        this.gamepadConnected = false;
        this.gamepadName = '';
        this.dispatchGamepadStatus();
      }
      return empty;
    }
    if (!this.gamepadConnected || this.gamepadName !== pad.id) {
      this.gamepadConnected = true;
      this.gamepadName = pad.id;
      this.dispatchGamepadStatus();
    }

    const ax0 = pad.axes[0] ?? 0;
    const ax1 = pad.axes[1] ?? 0;
    const moveMag = Math.hypot(ax0, ax1);
    let moveX = 0;
    let moveY = 0;
    if (moveMag > 0.16) {
      const scaled = Math.min(1, (moveMag - 0.16) / 0.84);
      moveX = (ax0 / moveMag) * scaled;
      moveY = (ax1 / moveMag) * scaled;
    }

    const rx = pad.axes[2] ?? 0;
    const ry = pad.axes[3] ?? 0;
    const aimMag = Math.hypot(rx, ry);
    if (aimMag > 0.24) {
      this.gamepadAimAngle = Math.atan2(ry, rx);
      this.gamepadAiming = true;
    } else {
      this.gamepadAiming = false;
    }

    const btn = (idx: number): boolean => {
      const b = pad.buttons[idx];
      return Boolean(b && (b.pressed || b.value > 0.35));
    };

    // Standard Gamepad mapping:
    // RT (7) / RB (5) = Attack; LT (6) = Super; A (0) / LB (4) = Flash; X (2) / B (1) = Gadget;
    // Y (3) = Interact (Dead Circuit buy / repair); Start (9) = Pause
    const atkNow = btn(7) || btn(5);
    const supNow = btn(6);
    const flsNow = btn(0) || btn(4);
    const gdgNow = btn(2) || btn(1);
    const intNow = btn(3);
    const pauseNow = btn(9);

    if (pauseNow && !this.prevGpPause) {
      this.onTogglePause?.();
    }
    this.prevGpPause = pauseNow;

    const atkJust = atkNow && !this.prevGpAttack;
    const supJust = supNow && !this.prevGpSuper;
    const flsJust = flsNow && !this.prevGpFlash;
    const gdgJust = gdgNow && !this.prevGpGadget;
    const intJust = intNow && !this.prevGpInteract;

    if (consumeEdges) {
      this.prevGpAttack = atkNow;
      this.prevGpSuper = supNow;
      this.prevGpFlash = flsNow;
      this.prevGpGadget = gdgNow;
      this.prevGpInteract = intNow;
    }

    return {
      active: true,
      moveX,
      moveY,
      aimAngle: this.gamepadAimAngle,
      aimMag: Math.max(0.25, Math.min(1, aimMag)),
      isAiming: this.gamepadAiming,
      attackPressed: atkNow,
      attackJustPressed: atkJust,
      superPressed: supNow,
      superJustPressed: supJust,
      flashJustPressed: flsJust,
      gadgetJustPressed: gdgJust,
      interactPressed: intNow,
      interactJustPressed: intJust,
    };
  }

  private dispatchGamepadStatus(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('gxu:gamepad-status', {
        detail: {
          connected: this.gamepadConnected,
          name: this.gamepadName,
        },
      })
    );
  }

  public destroy(): void {
    if (this.padCleanup) {
      this.padCleanup();
      this.padCleanup = null;
    }
    this.detachGlobalListeners();
    this.touchOverlayEl.remove();
  }

  private detectTouchMode(): void {
    const coarse =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    const narrow = window.innerWidth <= 860;
    const next = coarse || narrow || this.forcedTouch;
    if (next !== this.touchMode) {
      this.touchMode = next;
      this.syncTouchVisibility();
    }
  }

  private enableTouchFromGesture(): void {
    this.forcedTouch = true;
    if (!this.touchMode) {
      this.touchMode = true;
      this.syncTouchVisibility();
    }
  }

  private syncTouchVisibility(): void {
    const show = this.active && this.touchMode;
    this.touchOverlayEl.classList.toggle('hidden', !show);
    this.rootElement.classList.toggle('is-touch-mode', this.touchMode);
    if (this.boundPads) {
      this.boundPads.attackEl.classList.toggle('is-touch-pad', this.touchMode);
    }
  }

  private resetMoveStickVisual(): void {
    this.moveBaseEl.style.transform = '';
    this.moveKnobEl.style.transform = 'translate(-50%, -50%)';
    this.moveBaseEl.classList.remove('is-active');
  }

  private updateAimKnobVisual(
    knob: HTMLDivElement,
    dx: number,
    dy: number,
    visible: boolean
  ): void {
    knob.classList.toggle('hidden', !visible);
    knob.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
  }

  private hideAimKnobs(): void {
    this.attackKnobEl.classList.add('hidden');
    this.superKnobEl.classList.add('hidden');
  }

  // Bound event listeners
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.code === 'Equal' ||
        e.code === 'Minus' ||
        e.code === 'NumpadAdd' ||
        e.code === 'NumpadSubtract' ||
        e.code === 'Digit0')
    ) {
      e.preventDefault();
      return;
    }

    if (e.code === 'F3') {
      e.preventDefault();
      if (!e.repeat) {
        this.onToggleDebug();
      }
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault();
      if (!e.repeat) {
        this.onTogglePause?.();
      }
      return;
    }

    if (!this.active) return;

    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    this.keysDown.add(e.code);

    if (!e.repeat) {
      if (e.code === 'KeyE') {
        this.queuedSuperJustPressed = true;
        this.queuedAutoAim = !this.mouseMovedSinceFire;
        this.mouseMovedSinceFire = false;
        this.lastFireMouseX = this.mouseClientX;
        this.lastFireMouseY = this.mouseClientY;
      } else if (
        e.code === 'Space' ||
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight'
      ) {
        this.queuedFlashJustPressed = true;
      } else if (e.code === 'KeyQ' || e.code === 'KeyG') {
        this.queuedGadgetJustPressed = true;
      } else if (e.code === 'KeyB') {
        this.queuedInteractJustPressed = true;
      }
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    this.mouseClientX = e.clientX;
    this.mouseClientY = e.clientY;
    if (!this.mouseEverMoved) {
      this.mouseEverMoved = true;
      this.mouseMovedSinceFire = true;
      return;
    }
    const dist = Math.hypot(
      e.clientX - this.lastFireMouseX,
      e.clientY - this.lastFireMouseY
    );
    if (dist > 6) {
      this.mouseMovedSinceFire = true;
    }
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (!this.active) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-hud-interactive]')) {
      return;
    }

    if (this.forcedTouch && window.innerWidth > 860) {
      this.forcedTouch = false;
      this.detectTouchMode();
    }

    this.mouseClientX = e.clientX;
    this.mouseClientY = e.clientY;

    const didMoveMouse = this.mouseMovedSinceFire;
    this.mouseMovedSinceFire = false;
    this.lastFireMouseX = e.clientX;
    this.lastFireMouseY = e.clientY;

    if (e.button === 0) {
      this.mouseLeftDown = true;
      this.queuedAttackJustPressed = true;
      this.queuedAutoAim = !didMoveMouse;
    } else if (e.button === 2) {
      this.mouseRightDown = true;
      this.queuedSuperJustPressed = true;
      this.queuedAutoAim = !didMoveMouse;
    }
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.mouseLeftDown = false;
    } else if (e.button === 2) {
      this.mouseRightDown = false;
    }
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (this.active) {
      e.preventDefault();
    }
  };

  private readonly handleMoveZoneDown = (e: PointerEvent): void => {
    if (!this.active) return;
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    this.enableTouchFromGesture();
    if (this.moveDrag) return;

    try {
      this.moveZoneEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    const rect = this.moveBaseEl.getBoundingClientRect();
    const centerX = rect.left + rect.width * 0.5;
    const centerY = rect.top + rect.height * 0.5;

    this.moveDrag = {
      pointerId: e.pointerId,
      kind: 'move',
      originX: centerX,
      originY: centerY,
      currentX: e.clientX,
      currentY: e.clientY,
      moved: true,
    };
    this.moveBaseEl.classList.add('is-active');
    this.updateMoveVector(e.clientX, e.clientY);
  };

  private readonly handleMoveZoneMove = (e: PointerEvent): void => {
    if (!this.moveDrag || e.pointerId !== this.moveDrag.pointerId) return;
    e.preventDefault();
    this.updateMoveVector(e.clientX, e.clientY);
  };

  private readonly handleMoveZoneUp = (e: PointerEvent): void => {
    if (!this.moveDrag || e.pointerId !== this.moveDrag.pointerId) return;
    e.preventDefault();
    this.moveDrag = null;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.resetMoveStickVisual();
  };

  private updateMoveVector(clientX: number, clientY: number): void {
    if (!this.moveDrag) return;
    const dx = clientX - this.moveDrag.originX;
    const dy = clientY - this.moveDrag.originY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, MOVE_MAX_RADIUS);
    const angle = Math.atan2(dy, dx);
    const norm = clamped / MOVE_MAX_RADIUS;

    if (norm < MOVE_DEADZONE) {
      this.touchMoveX = 0;
      this.touchMoveY = 0;
    } else {
      const scaled = (norm - MOVE_DEADZONE) / (1 - MOVE_DEADZONE);
      this.touchMoveX = Math.cos(angle) * scaled;
      this.touchMoveY = Math.sin(angle) * scaled;
    }

    const kx = Math.cos(angle) * clamped;
    const ky = Math.sin(angle) * clamped;
    this.moveKnobEl.style.transform = `translate(calc(-50% + ${kx.toFixed(1)}px), calc(-50% + ${ky.toFixed(1)}px))`;
  }

  private readonly handleTouchStartGlobal = (e: TouchEvent): void => {
    this.enableTouchFromGesture();
    if (this.active && e.touches.length > 1) {
      e.preventDefault();
    }
  };

  private readonly handleTouchMoveGlobal = (e: TouchEvent): void => {
    if (!this.active) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-hud-scrollable]')) return;
    e.preventDefault();
  };

  private readonly handleGesturePrevent = (e: Event): void => {
    if (this.active) {
      e.preventDefault();
    }
  };

  private readonly handleResize = (): void => {
    this.detectTouchMode();
  };

  private readonly handleBlur = (): void => {
    this.reset();
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey || this.active) {
      e.preventDefault();
    }
  };

  private readonly handleGamepadConnected = (e: GamepadEvent): void => {
    this.gamepadConnected = true;
    this.gamepadName = e.gamepad.id;
    this.dispatchGamepadStatus();
  };

  private readonly handleGamepadDisconnected = (): void => {
    this.gamepadConnected = false;
    this.gamepadName = '';
    this.prevGpAttack = false;
    this.prevGpSuper = false;
    this.prevGpFlash = false;
    this.prevGpGadget = false;
    this.prevGpInteract = false;
    this.prevGpPause = false;
    this.dispatchGamepadStatus();
  };

  private attachGlobalListeners(): void {
    this.touchOverlayEl.style.touchAction = 'none';
    this.moveZoneEl.style.touchAction = 'none';

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('wheel', this.handleWheel, { passive: false });
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('blur', this.handleBlur);
    window.addEventListener('touchstart', this.handleTouchStartGlobal, {
      passive: false,
    });
    window.addEventListener('touchmove', this.handleTouchMoveGlobal, {
      passive: false,
    });
    window.addEventListener('gesturestart', this.handleGesturePrevent);
    window.addEventListener('gesturechange', this.handleGesturePrevent);
    window.addEventListener('gamepadconnected', this.handleGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.handleGamepadDisconnected);

    this.moveZoneEl.addEventListener('pointerdown', this.handleMoveZoneDown);
    this.moveZoneEl.addEventListener('pointermove', this.handleMoveZoneMove);
    this.moveZoneEl.addEventListener('pointerup', this.handleMoveZoneUp);
    this.moveZoneEl.addEventListener('pointercancel', this.handleMoveZoneUp);
  }

  private detachGlobalListeners(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('blur', this.handleBlur);
    window.removeEventListener('touchstart', this.handleTouchStartGlobal);
    window.removeEventListener('touchmove', this.handleTouchMoveGlobal);
    window.removeEventListener('gesturestart', this.handleGesturePrevent);
    window.removeEventListener('gesturechange', this.handleGesturePrevent);
    window.removeEventListener('gamepadconnected', this.handleGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.handleGamepadDisconnected);

    this.moveZoneEl.removeEventListener('pointerdown', this.handleMoveZoneDown);
    this.moveZoneEl.removeEventListener('pointermove', this.handleMoveZoneMove);
    this.moveZoneEl.removeEventListener('pointerup', this.handleMoveZoneUp);
    this.moveZoneEl.removeEventListener('pointercancel', this.handleMoveZoneUp);
  }
}
