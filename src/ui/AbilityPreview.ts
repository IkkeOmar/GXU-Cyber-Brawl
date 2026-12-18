import { CLASSES, CLASSES as CLASS_DEFS } from '../data/classes';
import { GADGETS } from '../data/gadgets';
import type { ClassId, GadgetId } from '../types';

export type AbilityPreviewTab = 'auto' | 'super' | 'gadget' | 'pve';

const LOOP_SEC = 2.4;
const TARGET_FRAME_MS = 33; // ~30 FPS throttle for ultra-low CPU/GPU footprint
const CANVAS_HEIGHT = 118;

const spriteCache = new Map<string, HTMLImageElement>();

function getCachedImage(src: string): HTMLImageElement {
  let img = spriteCache.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    spriteCache.set(src, img);
  }
  return img;
}

/**
 * Lightweight Canvas 2D holographic training arena inside the Lobby.
 * Renders looping 30 FPS demonstrations of all 8 Auto-Attacks, 8 Supers,
 * 24 Gadgets, and 8 PvE Cyber-Mods using existing 4-frame sprite sheets.
 */
export class AbilityPreview {
  public readonly root: HTMLDivElement;

  private readonly captionEl: HTMLDivElement;
  private readonly tabButtons = new Map<AbilityPreviewTab, HTMLButtonElement>();
  private readonly stageEl: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly resizeObserver: ResizeObserver | null = null;

  private classId: ClassId = 'hunter';
  private gadgetId: GadgetId = 'hunter_mines';
  private activeTab: AbilityPreviewTab = 'auto';
  private visible = true;
  private destroyed = false;

  private rafId = 0;
  private lastDrawMs = 0;
  private animTimeSec = 0;
  private loopCycle = 0;
  private lastPhase = 0;
  private logicalWidth = 340;
  private dpr = 1;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'ability-preview-card';

    const head = document.createElement('div');
    head.className = 'ability-preview-head';

    this.captionEl = document.createElement('div');
    this.captionEl.className = 'ability-preview-caption';

    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'ability-preview-tabs';

    const tabs: Array<{ id: AbilityPreviewTab; label: string }> = [
      { id: 'auto', label: 'AUTO' },
      { id: 'super', label: 'SUPER' },
      { id: 'gadget', label: 'GADGET' },
      { id: 'pve', label: 'PVE MOD' },
    ];

    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ability-preview-tab';
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        this.setTab(t.id);
      });
      this.tabButtons.set(t.id, btn);
      tabsWrap.appendChild(btn);
    }

    head.append(this.captionEl, tabsWrap);

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'ability-preview-stage';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ability-preview-canvas';
    this.ctx = this.canvas.getContext('2d');

    const badge = document.createElement('span');
    badge.className = 'ability-preview-badge';
    badge.textContent = 'LIVE SIM';

    this.stageEl.append(this.canvas, badge);
    this.root.append(head, this.stageEl);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(this.stageEl);
    }

    this.syncTabsAndCaption();
    this.resizeCanvas();
    this.startLoop();
  }

  public setSelection(classId: ClassId, gadgetId: GadgetId): void {
    const changed = this.classId !== classId || this.gadgetId !== gadgetId;
    this.classId = classId;
    this.gadgetId = gadgetId;
    // Warm sprite sheet + fallback portrait/sprite lazily
    getCachedImage(`./assets/sprites/${classId}_sheet.png`);
    getCachedImage(`./assets/sprites/${classId}.png`);
    if (changed) {
      this.animTimeSec = 0;
      this.lastPhase = 0;
    }
    this.syncTabsAndCaption();
  }

  public setTab(tab: AbilityPreviewTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.animTimeSec = 0;
    this.lastPhase = 0;
    this.syncTabsAndCaption();
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) {
      this.resizeCanvas();
      this.startLoop();
    } else {
      this.stopLoop();
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    this.resizeObserver?.disconnect();
    this.root.remove();
  }

  private syncTabsAndCaption(): void {
    for (const [id, btn] of this.tabButtons.entries()) {
      btn.classList.toggle('is-active', id === this.activeTab);
    }
    const cdef = CLASSES[this.classId];
    const gdef = GADGETS[this.gadgetId];
    if (this.activeTab === 'auto') {
      this.captionEl.textContent = `AUTO • ${cdef.autoTitle}`;
      this.captionEl.style.color = '#fb923c';
    } else if (this.activeTab === 'super') {
      this.captionEl.textContent = `SUPER • ${cdef.superTitle}`;
      this.captionEl.style.color = '#fde047';
    } else if (this.activeTab === 'gadget') {
      this.captionEl.textContent = `GADGET • ${gdef.name}`;
      this.captionEl.style.color = gdef.colorHex;
    } else {
      this.captionEl.textContent = `PVE MOD • ${cdef.hordePerk.title}`;
      this.captionEl.style.color = '#6ee7b7';
    }
  }

  private resizeCanvas(): void {
    if (typeof window === 'undefined') return;
    const rect = this.stageEl.getBoundingClientRect();
    const w = Math.max(220, Math.round(rect.width || 340));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    this.logicalWidth = w;
    this.dpr = dpr;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(CANVAS_HEIGHT * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  private startLoop(): void {
    if (this.destroyed || !this.visible || this.rafId !== 0) return;
    this.lastDrawMs = performance.now();
    const tick = (nowMs: number): void => {
      if (this.destroyed || !this.visible) {
        this.rafId = 0;
        return;
      }
      const elapsedMs = nowMs - this.lastDrawMs;
      if (elapsedMs >= TARGET_FRAME_MS) {
        const dt = Math.min(0.08, elapsedMs / 1000);
        this.lastDrawMs = nowMs;
        if (typeof document === 'undefined' || !document.hidden) {
          this.animTimeSec += dt;
          const phase = (this.animTimeSec % LOOP_SEC) / LOOP_SEC;
          if (phase < this.lastPhase) {
            this.loopCycle = (this.loopCycle + 1) % 3;
          }
          this.lastPhase = phase;
          this.render(phase);
        }
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private render(p: number): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.logicalWidth;
    const h = CANVAS_HEIGHT;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Holographic training floor
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#070e1b');
    bgGrad.addColorStop(1, '#0b1628');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle holographic grid
    ctx.strokeStyle = 'rgba(34, 230, 255, 0.08)';
    ctx.lineWidth = 1;
    const step = 24;
    ctx.beginPath();
    for (let gx = (w * 0.5) % step; gx < w; gx += step) {
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    for (let gy = 18; gy < h; gy += step) {
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
    }
    ctx.stroke();

    // Horizon glow line
    ctx.fillStyle = 'rgba(34, 230, 255, 0.14)';
    ctx.fillRect(0, h - 2, w, 2);

    const floorY = h * 0.72;
    const cdef = CLASS_DEFS[this.classId];
    const heroBaseX = w * 0.24;
    const dummyX = w * 0.73;

    // 2. Dispatch scenario to compute hero pose, world props, VFX, and popups
    if (this.activeTab === 'auto') {
      this.renderAutoScenario(ctx, w, floorY, p, heroBaseX, dummyX, cdef.colorHex);
    } else if (this.activeTab === 'super') {
      this.renderSuperScenario(ctx, w, floorY, p, heroBaseX, dummyX, cdef.colorHex);
    } else if (this.activeTab === 'gadget') {
      this.renderGadgetScenario(ctx, w, floorY, p, heroBaseX, dummyX);
    } else {
      this.renderPveScenario(ctx, w, floorY, p, heroBaseX, dummyX, cdef.colorHex);
    }

    ctx.restore();
  }

  // ==================== HELPERS ====================

  private drawHero(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    frame: 0 | 1 | 2 | 3,
    flipX = false,
    alpha = 1,
    ringColor = '#22e6ff',
    scale = 1
  ): void {
    const size = 66 * scale;

    // Shadow + team ring
    ctx.save();
    ctx.globalAlpha = 0.5 * alpha;
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.ellipse(x, y + 3, 18 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.85 * alpha;
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, 20 * scale, 7.5 * scale, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const sheet = getCachedImage(`./assets/sprites/${this.classId}_sheet.png`);
    const fallback = getCachedImage(`./assets/sprites/${this.classId}.png`);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    if (flipX) ctx.scale(-1, 1);

    if (sheet.complete && sheet.naturalWidth >= 640) {
      const sx = frame * 160;
      ctx.drawImage(sheet, sx, 0, 160, 160, -size * 0.5, -size + 6, size, size);
    } else if (fallback.complete && fallback.naturalWidth > 0) {
      ctx.drawImage(fallback, -size * 0.5, -size + 6, size, size);
    } else {
      ctx.fillStyle = ringColor;
      ctx.beginPath();
      ctx.arc(0, -size * 0.4, 16, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawDummy(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    kind: 'enemy' | 'ally' | 'zombie' | 'boss',
    hpRatio: number,
    hitFlash = false,
    tag?: string
  ): void {
    const r = kind === 'boss' ? 20 : kind === 'zombie' ? 12 : 14;
    const hBody = kind === 'boss' ? 42 : 30;
    const ring =
      kind === 'ally'
        ? '#22f59a'
        : kind === 'zombie' || kind === 'boss'
          ? '#84cc16'
          : '#ff3b5c';
    const fill = hitFlash
      ? '#ffffff'
      : kind === 'ally'
        ? '#10b981'
        : kind === 'zombie'
          ? '#4d7c0f'
          : kind === 'boss'
            ? '#991b1b'
            : '#be123c';

    ctx.save();
    // Ground ring
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(x, y + 3, r + 3, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ring;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, r + 4, 6.5, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Holographic dummy silhouette
    ctx.fillStyle = fill;
    ctx.strokeStyle = hitFlash ? '#ffffff' : 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(x - r * 0.72, y - hBody + 4, r * 1.44, hBody - 4, 6);
    ctx.fill();
    ctx.stroke();

    // Visor
    ctx.fillStyle = hitFlash
      ? '#ffffff'
      : kind === 'ally'
        ? '#a7f3d0'
        : kind === 'zombie' || kind === 'boss'
          ? '#bef264'
          : '#fda4af';
    ctx.fillRect(x - r * 0.48, y - hBody + 10, r * 0.96, 4);

    // HP Bar
    const barW = kind === 'boss' ? 46 : 32;
    const barX = x - barW * 0.5;
    const barY = y - hBody - 7;
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(barX, barY, barW, 4.5);
    ctx.fillStyle = kind === 'ally' ? '#22f59a' : '#ff3b5c';
    ctx.fillRect(barX + 0.5, barY + 0.5, (barW - 1) * Math.max(0, Math.min(1, hpRatio)), 3.5);

    if (tag) {
      ctx.font = '700 9px Orbitron, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = ring;
      ctx.fillText(tag, x, barY - 4);
    }
    ctx.restore();
  }

  private drawObstacle(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    kind: 'wall' | 'crate',
    broken = false
  ): void {
    if (broken) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x - 12, y - 24, 24, 24);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.fillStyle = kind === 'wall' ? '#1e2d48' : '#6b4226';
    ctx.strokeStyle = kind === 'wall' ? '#38bdf8' : '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.fillRect(x - 12, y - 28, 24, 28);
    ctx.strokeRect(x - 12, y - 28, 24, 28);
    ctx.restore();
  }

  private drawPopup(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    text: string,
    color: string,
    progress: number
  ): void {
    if (progress < 0 || progress > 1) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - progress * progress);
    ctx.font = '800 11px Orbitron, sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeText(text, x, y - progress * 18);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y - progress * 18);
    ctx.restore();
  }

  private drawLaserBeam(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    color: string,
    width: number,
    alpha: number
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.5, width * 0.35);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  private drawSlashArc(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    startAng: number,
    endAng: number,
    color: string,
    alpha: number
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, radius, startAng, endAng);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, radius, startAng, endAng);
    ctx.stroke();
    ctx.restore();
  }

  // ==================== 1. AUTO-ATTACKS (ALL 8) ====================

  private renderAutoScenario(
    ctx: CanvasRenderingContext2D,
    w: number,
    y: number,
    p: number,
    heroX: number,
    dummyX: number,
    color: string
  ): void {
    const midY = y - 16;
    const isHit = p >= 0.36 && p <= 0.65;

    switch (this.classId) {
      case 'brawler': {
        const moveX = p < 0.3 ? heroX + (p / 0.3) * (dummyX - heroX - 42) : heroX + (dummyX - heroX - 42);
        const frame: 0 | 1 | 2 | 3 = p < 0.3 ? (Math.floor(p * 20) % 2 === 0 ? 1 : 2) : p < 0.72 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', isHit ? 0.68 : 1, p > 0.35 && p < 0.45);
        this.drawHero(ctx, moveX, y, frame, false, 1, color);
        if (p >= 0.32 && p <= 0.65) {
          const ap = (p - 0.32) / 0.33;
          this.drawSlashArc(ctx, moveX + 12, midY, 34, -0.8, 0.8, color, 1 - ap * 0.6);
          this.drawPopup(ctx, dummyX, y - 42, '-870', '#fb923c', ap);
        }
        break;
      }
      case 'mech': {
        const hx = dummyX - 46;
        const frame: 0 | 1 | 2 | 3 = p >= 0.28 && p <= 0.68 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', isHit ? 0.65 : 1, p > 0.36 && p < 0.46);
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.32 && p <= 0.7) {
          const ap = (p - 0.32) / 0.38;
          this.drawSlashArc(ctx, hx + 8, midY, 44, -1.0, 1.0, color, 1 - ap * 0.7);
          this.drawPopup(ctx, dummyX, y - 42, '-940', '#38bdf8', ap);
        }
        break;
      }
      case 'medic': {
        const allyX = w * 0.48;
        const frame: 0 | 1 | 2 | 3 = p >= 0.2 && p <= 0.55 ? 3 : 0;
        this.drawDummy(ctx, allyX, y, 'ally', p > 0.4 ? 0.95 : 0.62, false, 'ALLY');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.55 ? 0.72 : 1, p > 0.52 && p < 0.62);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.25 && p <= 0.6) {
          const bp = (p - 0.25) / 0.35;
          const bx = heroX + 20 + bp * (dummyX - heroX - 24);
          ctx.fillStyle = '#22f59a';
          ctx.beginPath();
          ctx.arc(bx, midY, 5.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (p > 0.4) {
          this.drawPopup(ctx, allyX, y - 42, '+735', '#22f59a', (p - 0.4) / 0.5);
        }
        if (p > 0.55) {
          this.drawPopup(ctx, dummyX, y - 42, 'POISON', '#a3e635', (p - 0.55) / 0.45);
        }
        break;
      }
      case 'assassin': {
        const dashEnd = dummyX - 30;
        const hx = p < 0.22 ? heroX : p < 0.42 ? heroX + ((p - 0.22) / 0.2) * (dashEnd - heroX) : dashEnd;
        const frame: 0 | 1 | 2 | 3 = p >= 0.22 && p <= 0.7 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.64 : 1, p > 0.4 && p < 0.5);
        if (p >= 0.22 && p < 0.45) {
          this.drawHero(ctx, heroX + (hx - heroX) * 0.4, y, 3, false, 0.35, color);
        }
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.38 && p <= 0.78) {
          const ap = (p - 0.38) / 0.4;
          this.drawSlashArc(ctx, hx + 10, midY, 28, -0.9, 0.9, '#f472b6', 1 - ap * 0.7);
          this.drawPopup(ctx, dummyX, y - 42, '-900 VENOM', '#c084fc', ap);
        }
        break;
      }
      case 'hunter': {
        const kick = p >= 0.28 && p <= 0.4 ? -7 : 0;
        const frame: 0 | 1 | 2 | 3 = p >= 0.24 && p <= 0.56 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.32 ? 0.52 : 1, p > 0.29 && p < 0.39);
        this.drawHero(ctx, heroX + kick, y, frame, false, 1, color);
        if (p >= 0.28 && p <= 0.52) {
          const bp = (p - 0.28) / 0.24;
          this.drawLaserBeam(ctx, heroX + 20, midY, dummyX, midY, '#22e6ff', 4.5, 1 - bp);
          this.drawPopup(ctx, dummyX, y - 42, '-1400', '#22e6ff', (p - 0.28) / 0.55);
        }
        break;
      }
      case 'hazard': {
        const wallX = w * 0.48;
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.48 ? 3 : 0;
        this.drawObstacle(ctx, wallX, y, 'wall');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.55 ? 0.7 : 1, p > 0.54 && p < 0.64);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.2 && p <= 0.55) {
          const fp = (p - 0.2) / 0.35;
          const bx = heroX + 16 + fp * (dummyX - heroX - 16);
          const by = midY - Math.sin(fp * Math.PI) * 52;
          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(bx, by, 6, 0, Math.PI * 2);
          ctx.fill();
        }
        if (p > 0.55 && p < 0.9) {
          const ep = (p - 0.55) / 0.35;
          ctx.strokeStyle = `rgba(245, 158, 11, ${1 - ep})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(dummyX, y, 16 + ep * 24, 9 + ep * 12, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, dummyX, y - 42, '-875 BURN', '#f59e0b', ep);
        }
        break;
      }
      case 'jester': {
        const mode = this.loopCycle; // 0 shotgun, 1 gun, 2 slash
        const hx = mode === 2 ? dummyX - 42 : heroX;
        const frame: 0 | 1 | 2 | 3 = p >= 0.25 && p <= 0.6 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.4 ? 0.66 : 1, p > 0.35 && p < 0.46);
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.28 && p <= 0.62) {
          const ap = (p - 0.28) / 0.34;
          if (mode === 0) {
            for (let s = -2; s <= 2; s++) {
              const px = hx + 18 + ap * (dummyX - hx - 18);
              const py = midY + s * ap * 11;
              ctx.fillStyle = '#ff2ebd';
              ctx.beginPath();
              ctx.arc(px, py, 3, 0, Math.PI * 2);
              ctx.fill();
            }
            this.drawPopup(ctx, dummyX, y - 42, 'SHOTGUN -920', '#ff2ebd', ap);
          } else if (mode === 1) {
            this.drawLaserBeam(ctx, hx + 18, midY, dummyX, midY, '#a855f7', 3.5, 1 - ap);
            this.drawPopup(ctx, dummyX, y - 42, 'GUN -880', '#c084fc', ap);
          } else {
            this.drawSlashArc(ctx, hx + 12, midY, 34, -0.9, 0.9, '#ff2ebd', 1 - ap * 0.7);
            this.drawPopup(ctx, dummyX, y - 42, 'SLASH -980', '#ff2ebd', ap);
          }
        }
        break;
      }
      case 'glitcher': {
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.45 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.5 ? 0.76 : 1, p > 0.52 && p < 0.62);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.18 && p < 0.42) {
          const tp = (p - 0.18) / 0.24;
          const mx = heroX + 16 + tp * (dummyX - heroX - 16);
          const my = midY - Math.sin(tp * Math.PI) * 32;
          ctx.fillStyle = '#a3e635';
          ctx.fillRect(mx - 4, my - 4, 8, 8);
        } else if (p >= 0.42 && p <= 0.92) {
          const zp = (p - 0.42) / 0.5;
          ctx.save();
          ctx.fillStyle = 'rgba(163, 230, 53, 0.18)';
          ctx.strokeStyle = '#a3e635';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(dummyX, y, 28, 12, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
          this.drawPopup(ctx, dummyX, y - 42, 'SHOCK -625', '#a3e635', zp);
        }
        break;
      }
    }
  }

  // ==================== 2. SUPER ABILITIES (ALL 8) ====================

  private renderSuperScenario(
    ctx: CanvasRenderingContext2D,
    w: number,
    y: number,
    p: number,
    heroX: number,
    dummyX: number,
    color: string
  ): void {
    const midY = y - 16;
    switch (this.classId) {
      case 'brawler': {
        const hx = heroX + Math.min(1, p / 0.65) * (dummyX - heroX - 38);
        const frame: 0 | 1 | 2 | 3 = p >= 0.18 && p <= 0.78 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.55 : 1, p > 0.42 && p < 0.54);
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.2 && p <= 0.8) {
          const sp = (p - 0.2) / 0.6;
          this.drawSlashArc(ctx, hx, y - 10, 36, sp * 12, sp * 12 + 4.4, '#ff7b29', 0.9);
          this.drawPopup(ctx, dummyX, y - 44, '-1250 WHIRLWIND', '#fbbf24', sp);
        }
        break;
      }
      case 'mech': {
        const hx = dummyX - 52;
        const allyX = w * 0.24;
        const frame: 0 | 1 | 2 | 3 = p >= 0.2 && p <= 0.55 ? 3 : 0;
        const kb = p > 0.4 ? Math.min(24, ((p - 0.4) / 0.3) * 24) : 0;
        this.drawDummy(ctx, allyX, y, 'ally', 0.9, false, 'SHIELD');
        this.drawDummy(ctx, dummyX + kb, y, 'enemy', p > 0.42 ? 0.68 : 1, p > 0.4 && p < 0.5);
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.35 && p <= 0.85) {
          const sp = (p - 0.35) / 0.5;
          ctx.strokeStyle = `rgba(56, 189, 248, ${1 - sp})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(hx, y, 24 + sp * 46, 10 + sp * 20, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, dummyX + kb, y - 44, '-780 SLAM', '#38bdf8', sp);
        }
        break;
      }
      case 'medic': {
        const allyX = w * 0.55;
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.42 ? 3 : 0;
        const zoneX = w * 0.46;
        if (p >= 0.25) {
          ctx.save();
          ctx.fillStyle = 'rgba(34, 245, 154, 0.16)';
          ctx.strokeStyle = '#22f59a';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(zoneX, y, 64, 22, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        this.drawDummy(ctx, allyX, y, 'ally', p > 0.3 ? Math.min(1, 0.45 + (p - 0.3) * 0.7) : 0.45, false, '+540/s');
        this.drawHero(ctx, heroX + 34, y, frame, false, 1, color);
        if (p > 0.35) {
          this.drawPopup(ctx, allyX, y - 44, '+540 HP', '#22f59a', (p - 0.35) / 0.55);
        }
        break;
      }
      case 'assassin': {
        const frame: 0 | 1 | 2 | 3 = p >= 0.18 && p <= 0.48 ? 3 : 0;
        const alpha = p >= 0.22 && p <= 0.85 ? 0.38 : 1;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.42 ? 0.52 : 1, p > 0.4 && p < 0.52);
        this.drawHero(ctx, heroX + 18, y, frame, false, alpha, color);
        if (p >= 0.24 && p <= 0.65) {
          const sp = (p - 0.24) / 0.41;
          for (let i = 0; i < 8; i++) {
            const ang = (i / 8) * Math.PI * 2;
            const dist = sp * 140;
            ctx.fillStyle = '#c084fc';
            ctx.beginPath();
            ctx.arc(heroX + 18 + Math.cos(ang) * dist, midY + Math.sin(ang) * dist * 0.38, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
          this.drawPopup(ctx, dummyX, y - 44, 'INVIS + NOVA', '#e879f9', sp);
        }
        break;
      }
      case 'hunter': {
        const wallX = w * 0.49;
        const frame: 0 | 1 | 2 | 3 = p >= 0.24 && p <= 0.65 ? 3 : 0;
        this.drawObstacle(ctx, wallX, y, 'wall');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.34 ? 0.35 : 1, p > 0.3 && p < 0.44);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.26 && p <= 0.62) {
          const bp = (p - 0.26) / 0.36;
          this.drawLaserBeam(ctx, heroX + 20, midY, w - 12, midY, '#22e6ff', 9 * (1 - bp * 0.5), 1 - bp * 0.6);
          this.drawPopup(ctx, dummyX, y - 44, '-1850 PIERCE', '#22e6ff', bp);
        }
        break;
      }
      case 'hazard': {
        const crateX = w * 0.64;
        const broken = p > 0.52;
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.46 ? 3 : 0;
        this.drawObstacle(ctx, crateX, y, 'crate', broken);
        this.drawDummy(ctx, dummyX + 14, y, 'enemy', p > 0.56 ? 0.52 : 1, p > 0.52 && p < 0.64);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.2 && p <= 0.52) {
          const fp = (p - 0.2) / 0.32;
          const bx = heroX + 18 + fp * (crateX - heroX - 10);
          const by = midY - Math.sin(fp * Math.PI) * 56;
          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(bx, by, 7, 0, Math.PI * 2);
          ctx.fill();
        }
        if (p > 0.52 && p < 0.92) {
          const ep = (p - 0.52) / 0.4;
          for (let i = -1; i <= 1; i++) {
            ctx.strokeStyle = `rgba(251, 191, 36, ${1 - ep})`;
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.ellipse(crateX + 18 + i * 22, y, 12 + ep * 18, 6 + ep * 9, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
          this.drawPopup(ctx, dummyX + 14, y - 44, '-1250 CLUSTER', '#fde047', ep);
        }
        break;
      }
      case 'jester': {
        const boxX = w * 0.56;
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.42 ? 3 : 0;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.58 ? 0.6 : 1, p > 0.55 && p < 0.65);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.2 && p < 0.58) {
          const bounce = Math.abs(Math.sin(p * 18)) * 8;
          ctx.fillStyle = '#ff2ebd';
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 2;
          ctx.fillRect(boxX - 10, y - 20 - bounce, 20, 20);
          ctx.strokeRect(boxX - 10, y - 20 - bounce, 20, 20);
          ctx.fillStyle = '#ffffff';
          ctx.font = '900 12px Orbitron, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('?', boxX, y - 6 - bounce);
        } else if (p >= 0.58) {
          const ep = (p - 0.58) / 0.42;
          ctx.strokeStyle = `rgba(255, 46, 189, ${1 - ep})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(boxX, y, 22 + ep * 48, 10 + ep * 18, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, boxX, y - 44, 'CYBER-BOX!', '#fde047', ep);
        }
        break;
      }
      case 'glitcher': {
        const wellX = w * 0.64;
        const pull = p >= 0.3 && p <= 0.85 ? ((p - 0.3) / 0.55) * 26 : 0;
        const frame: 0 | 1 | 2 | 3 = p >= 0.16 && p <= 0.44 ? 3 : 0;
        if (p >= 0.26 && p <= 0.9) {
          ctx.save();
          ctx.fillStyle = 'rgba(168, 85, 247, 0.22)';
          ctx.strokeStyle = '#a3e635';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(wellX, y, 52, 20, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        this.drawDummy(ctx, wellX + 36 - pull, y, 'enemy', p > 0.5 ? 0.68 : 1, p > 0.48 && p < 0.58);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.35 && p <= 0.85) {
          this.drawPopup(ctx, wellX, y - 44, 'VORTEX -650', '#a3e635', (p - 0.35) / 0.5);
        }
        break;
      }
    }
  }

  // ==================== 3. ALL 24 GADGETS ====================

  private renderGadgetScenario(
    ctx: CanvasRenderingContext2D,
    w: number,
    y: number,
    p: number,
    heroX: number,
    dummyX: number
  ): void {
    const midY = y - 16;
    const gdef = GADGETS[this.gadgetId];
    const gCol = gdef.colorHex;
    const frame: 0 | 1 | 2 | 3 = p >= 0.18 && p <= 0.58 ? 3 : 0;

    switch (this.gadgetId) {
      case 'brawler_grapple': {
        const pulledX = p < 0.5 ? dummyX : dummyX - ((p - 0.5) / 0.35) * (dummyX - heroX - 42);
        const clampedX = Math.max(heroX + 42, pulledX);
        this.drawDummy(ctx, clampedX, y, 'enemy', p > 0.5 ? 0.82 : 1, p > 0.48 && p < 0.58);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.22 && p <= 0.85) {
          const hookX = p < 0.5 ? heroX + ((p - 0.22) / 0.28) * (dummyX - heroX) : clampedX;
          ctx.strokeStyle = '#22e6ff';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(heroX + 16, midY);
          ctx.lineTo(hookX, midY);
          ctx.stroke();
          if (p > 0.5) this.drawPopup(ctx, clampedX, y - 42, 'HOOK + STUN', '#22e6ff', (p - 0.5) / 0.4);
        }
        break;
      }
      case 'brawler_wavebreak': {
        const crateX = w * 0.5;
        this.drawObstacle(ctx, crateX, y, 'crate', p > 0.42);
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.55 ? 0.65 : 1, p > 0.52 && p < 0.62);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.24 && p <= 0.64) {
          const sp = (p - 0.24) / 0.4;
          const sx = heroX + 18 + sp * (dummyX - heroX);
          ctx.fillStyle = '#f97316';
          ctx.fillRect(sx - 10, midY - 4, 20, 8);
          if (p > 0.5) this.drawPopup(ctx, dummyX, y - 42, 'PIERCE CRATE', '#f97316', (p - 0.5) / 0.4);
        }
        break;
      }
      case 'brawler_adrenaline': {
        const hx = heroX + Math.sin(p * Math.PI) * 70;
        const walkF: 0 | 1 | 2 | 3 = p < 0.5 ? (Math.floor(p * 24) % 2 === 0 ? 1 : 2) : 3;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.55 ? 0.6 : 1, p > 0.5 && p < 0.65);
        this.drawHero(ctx, hx, y, walkF, false, 1, '#fbbf24');
        this.drawPopup(ctx, hx, y - 44, '+40% SPD / +30% ATK', '#fbbf24', p);
        break;
      }
      case 'mech_bulwark': {
        this.drawDummy(ctx, dummyX, y, 'enemy', 1);
        this.drawHero(ctx, heroX + 18, y, 0, false, 1, '#93c5fd');
        // Directional shield arc
        ctx.strokeStyle = '#93c5fd';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(heroX + 26, midY, 24, -0.85, 0.85);
        ctx.stroke();
        // Incoming shot bouncing off shield
        const sx = dummyX - 14 - ((p * 1.4) % 1) * (dummyX - heroX - 66);
        ctx.fillStyle = '#ff3b5c';
        ctx.beginPath();
        ctx.arc(sx, midY, 4, 0, Math.PI * 2);
        ctx.fill();
        this.drawPopup(ctx, heroX + 24, y - 44, 'BLOCK + 500/s', '#93c5fd', (p * 1.2) % 1);
        break;
      }
      case 'mech_damagebank': {
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.65 ? 0.65 : 1, p > 0.64 && p < 0.75);
        this.drawHero(ctx, heroX + 14, y, p > 0.52 ? 3 : 0, false, 1, '#a78bfa');
        if (p < 0.52) {
          const sx = dummyX - (p / 0.52) * (dummyX - heroX - 24);
          ctx.fillStyle = '#ff3b5c';
          ctx.beginPath();
          ctx.arc(sx, midY, 4.5, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, heroX + 14, y - 44, 'BANKING DMG', '#a78bfa', p / 0.52);
        } else {
          const bp = (p - 0.52) / 0.3;
          const bx = heroX + 20 + Math.min(1, bp) * (dummyX - heroX - 20);
          ctx.fillStyle = '#c084fc';
          ctx.beginPath();
          ctx.arc(bx, midY, 7, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, dummyX, y - 44, 'DISCHARGE!', '#a78bfa', (p - 0.52) / 0.45);
        }
        break;
      }
      case 'mech_taunt': {
        const pull = p > 0.3 ? Math.min(28, (p - 0.3) * 55) : 0;
        this.drawDummy(ctx, dummyX - pull, y, 'enemy', p > 0.35 ? 0.85 : 1, p > 0.3 && p < 0.4);
        this.drawHero(ctx, heroX + 28, y, frame, false, 1, gCol);
        if (p >= 0.22 && p <= 0.75) {
          const sp = (p - 0.22) / 0.53;
          ctx.strokeStyle = `rgba(244, 114, 182, ${1 - sp})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(heroX + 28, y, 22 + sp * 95, 10 + sp * 30, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, dummyX - pull, y - 44, 'TAUNT + STUN', '#f472b6', sp);
        }
        break;
      }
      case 'medic_globalheal': {
        const allyX = w * 0.72;
        this.drawDummy(ctx, allyX, y, 'ally', p > 0.35 ? 0.92 : 0.45, false, '+29% HP');
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.22 && p <= 0.85) {
          const sp = (p - 0.22) / 0.63;
          ctx.strokeStyle = `rgba(74, 222, 128, ${1 - sp})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(heroX, y, 16 + sp * 160, 8 + sp * 40, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, allyX, y - 44, '+GLOBAL HEAL', '#4ade80', sp);
        }
        break;
      }
      case 'medic_redgun': {
        const allyX = w * 0.45;
        this.drawDummy(ctx, allyX, y, 'ally', p > 0.5 ? 0.95 : 0.5, false, 'SIPHON');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.72 : 1, p > 0.42 && p < 0.52);
        this.drawHero(ctx, heroX, y, frame, false, 1, '#ef4444');
        if (p >= 0.2 && p <= 0.5) {
          const bx = heroX + 18 + ((p - 0.2) / 0.3) * (dummyX - heroX - 18);
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.arc(bx, midY, 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (p > 0.5) {
          const hp = (p - 0.5) / 0.45;
          const sx = dummyX - hp * (dummyX - allyX);
          ctx.fillStyle = '#22f59a';
          ctx.beginPath();
          ctx.arc(sx, midY - Math.sin(hp * Math.PI) * 20, 4.5, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, allyX, y - 44, '+HEAL', '#22f59a', hp);
        }
        break;
      }
      case 'medic_nanobarrier': {
        const allyX = w * 0.5;
        if (p >= 0.2) {
          ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(w * 0.38, y, 74, 24, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        this.drawDummy(ctx, allyX, y, 'ally', 0.85, false, '+1200 SHD');
        this.drawHero(ctx, heroX + 14, y, frame, false, 1, '#34d399');
        if (p > 0.3) this.drawPopup(ctx, allyX, y - 44, '+1200 SHIELD', '#34d399', (p - 0.3) / 0.65);
        break;
      }
      case 'assassin_dashfrenzy': {
        const hx = heroX + ((p * 2.2) % 1) * (dummyX - heroX - 18);
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.5 ? 0.55 : 1, Math.floor(p * 6) % 2 === 1);
        this.drawHero(ctx, hx - 22, y, 3, false, 0.35, gCol);
        this.drawHero(ctx, hx, y, 3, false, 1, gCol);
        this.drawPopup(ctx, dummyX, y - 44, 'DASH FRENZY', gCol, p);
        break;
      }
      case 'assassin_poisonfrenzy': {
        const hx = dummyX - 38;
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.4 ? 0.58 : 1, p > 0.35 && p < 0.45);
        this.drawHero(ctx, hx, y, frame, false, 1, gCol);
        if (p >= 0.28) {
          this.drawSlashArc(ctx, hx + 10, midY, 28, -0.9, 0.9, '#84cc16', 0.85);
          this.drawPopup(ctx, dummyX, y - 44, 'VENOM 20%', '#84cc16', (p - 0.28) / 0.65);
        }
        break;
      }
      case 'assassin_toxicflask': {
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.65 : 1);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p < 0.42) {
          const fp = p / 0.42;
          const fx = heroX + 16 + fp * (dummyX - heroX - 16);
          const fy = midY - Math.sin(fp * Math.PI) * 44;
          ctx.fillStyle = '#a3e635';
          ctx.beginPath();
          ctx.arc(fx, fy, 5.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = 'rgba(163, 230, 53, 0.22)';
          ctx.strokeStyle = '#a3e635';
          ctx.beginPath();
          ctx.ellipse(dummyX, y, 42, 15, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          this.drawPopup(ctx, dummyX, y - 44, 'TOXIC POOL', '#a3e635', (p - 0.42) / 0.58);
        }
        break;
      }
      case 'hunter_mines': {
        const mineX = w * 0.52;
        const detonated = p > 0.58;
        const dX = w * 0.84 - Math.min(0.68, p) * (w * 0.34);
        this.drawDummy(ctx, dX, y, 'enemy', detonated ? 0.58 : 1, p > 0.58 && p < 0.68);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (!detonated) {
          ctx.fillStyle = '#fb923c';
          ctx.beginPath();
          ctx.arc(mineX, y, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(251, 146, 60, 0.5)';
          ctx.beginPath();
          ctx.ellipse(mineX, y, 16, 6, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const ep = (p - 0.58) / 0.42;
          ctx.strokeStyle = `rgba(251, 146, 60, ${1 - ep})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(mineX, y, 18 + ep * 28, 8 + ep * 12, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, mineX, y - 42, 'MINE BOOM!', '#fb923c', ep);
        }
        break;
      }
      case 'hunter_scope': {
        const wallX = w * 0.48;
        this.drawObstacle(ctx, wallX, y, 'wall');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.38 ? 0.52 : 1, p > 0.34 && p < 0.45);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.28 && p <= 0.7) {
          const bp = (p - 0.28) / 0.42;
          this.drawLaserBeam(ctx, heroX + 18, midY, dummyX, midY, '#38bdf8', 4.5, 1 - bp * 0.6);
          this.drawPopup(ctx, dummyX, y - 44, 'WALL PIERCE', '#38bdf8', bp);
        }
        break;
      }
      case 'hunter_spotter': {
        this.drawDummy(ctx, dummyX - 18, y, 'enemy', p > 0.42 ? 0.65 : 1, p > 0.4 && p < 0.5);
        this.drawDummy(ctx, dummyX + 28, y, 'enemy', p > 0.56 ? 0.78 : 1, p > 0.54 && p < 0.64);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.2 && p < 0.42) {
          const bx = heroX + 18 + ((p - 0.2) / 0.22) * (dummyX - 18 - heroX - 18);
          ctx.fillStyle = '#67e8f9';
          ctx.beginPath();
          ctx.arc(bx, midY, 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (p >= 0.42 && p <= 0.85) {
          const sp = (p - 0.42) / 0.43;
          for (let a = -1; a <= 1; a++) {
            ctx.fillStyle = '#67e8f9';
            ctx.beginPath();
            ctx.arc(dummyX - 18 + sp * 52, midY + a * sp * 14, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
          this.drawPopup(ctx, dummyX, y - 44, 'SPLIT ×3 + SLOW', '#67e8f9', sp);
        }
        break;
      }
      case 'hazard_concussion': {
        const startX = heroX + 34;
        const wallX = w * 0.56;
        const dX = p < 0.35 ? startX : startX + Math.min(1, (p - 0.35) / 0.35) * (dummyX - startX);
        this.drawObstacle(ctx, wallX, y, 'wall');
        this.drawDummy(ctx, dX, y, 'enemy', p > 0.38 ? 0.82 : 1, p > 0.34 && p < 0.44);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.3 && p <= 0.8) {
          this.drawPopup(ctx, dX, y - 44, 'SHOVE OVER WALL', gCol, (p - 0.3) / 0.5);
        }
        break;
      }
      case 'hazard_burnmode': {
        if (p >= 0.2) {
          ctx.fillStyle = 'rgba(249, 115, 22, 0.22)';
          ctx.strokeStyle = '#f97316';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(w * 0.52, y, 74, 22, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.35 ? 0.62 : 1, Math.floor(p * 10) % 2 === 0 && p > 0.35);
        this.drawHero(ctx, heroX + 26, y, frame, false, 1, '#f97316');
        if (p > 0.3) this.drawPopup(ctx, dummyX, y - 44, 'BURN FIELD', '#f97316', (p - 0.3) / 0.65);
        break;
      }
      case 'hazard_thermite': {
        const wallX = w * 0.48;
        this.drawObstacle(ctx, wallX, y, 'wall');
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.5 ? 0.56 : 1, p > 0.48 && p < 0.58);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.2 && p < 0.48) {
          const bx = heroX + 18 + ((p - 0.2) / 0.28) * (dummyX - heroX - 18);
          ctx.fillStyle = '#fb923c';
          ctx.beginPath();
          ctx.arc(bx, midY, 6, 0, Math.PI * 2);
          ctx.fill();
        } else if (p >= 0.48) {
          const ep = (p - 0.48) / 0.52;
          ctx.strokeStyle = `rgba(251, 146, 60, ${1 - ep})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(dummyX, y, 16 + ep * 32, 8 + ep * 14, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, dummyX, y - 44, 'THERMITE PIERCE', '#fb923c', ep);
        }
        break;
      }
      case 'jester_luckydraw': {
        this.drawHero(ctx, w * 0.48, y, frame, false, 1, gCol);
        const icons = ['+1500 HEAL', '+60% SURGE', 'SHOCK STUN'];
        const label = icons[this.loopCycle % 3];
        this.drawPopup(ctx, w * 0.48, y - 44, `🎲 ${label}`, '#fde047', p);
        break;
      }
      case 'jester_mirrorshot': {
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.62 : 1, (p > 0.4 && p < 0.48) || (p > 0.6 && p < 0.68));
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.18 && p <= 0.88) {
          const cp = (p - 0.18) / 0.7;
          const dist = cp < 0.5 ? cp * 2 : (1 - cp) * 2;
          const cx = heroX + 18 + dist * (dummyX - heroX + 12);
          ctx.save();
          ctx.translate(cx, midY);
          ctx.rotate(cp * 16);
          ctx.fillStyle = '#e879f9';
          ctx.fillRect(-6, -4, 12, 8);
          ctx.restore();
          this.drawPopup(ctx, dummyX, y - 44, 'BOOMERANG ×2', '#e879f9', cp);
        }
        break;
      }
      case 'jester_twinchaos': {
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.45 ? 0.55 : 1, p > 0.4 && p < 0.52);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.22 && p <= 0.62) {
          const tp = (p - 0.22) / 0.4;
          const x1 = heroX + 18 + tp * (dummyX - heroX - 18);
          const x2 = heroX + 8 + tp * (dummyX - heroX - 18);
          ctx.fillStyle = '#ff2ebd';
          ctx.beginPath();
          ctx.arc(x1, midY - 4, 5, 0, Math.PI * 2);
          ctx.arc(x2, midY + 5, 4, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, dummyX, y - 44, 'TWIN SHOT +60%', '#f472b6', tp);
        }
        break;
      }
      case 'glitcher_systemcrash': {
        this.drawDummy(ctx, dummyX, y, 'enemy', p > 0.38 ? 0.75 : 1, p > 0.35 && p < 0.45);
        this.drawHero(ctx, heroX + 24, y, frame, false, 1, gCol);
        if (p >= 0.25 && p <= 0.85) {
          const sp = (p - 0.25) / 0.6;
          ctx.strokeStyle = `rgba(34, 230, 255, ${1 - sp})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(heroX + 24, y, 22 + sp * 140, 10 + sp * 42, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, dummyX, y - 44, 'GLITCH STUN 1.2s', '#22e6ff', sp);
        }
        break;
      }
      case 'glitcher_datawipe': {
        this.drawDummy(ctx, dummyX, y, 'enemy', 1);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        if (p >= 0.25 && p <= 0.85) {
          const sp = (p - 0.25) / 0.6;
          const sx = dummyX - sp * (dummyX - heroX);
          ctx.fillStyle = '#fde047';
          ctx.beginPath();
          ctx.arc(sx, midY - Math.sin(sp * Math.PI) * 18, 5, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, heroX, y - 44, '+STEAL SUPER', '#fde047', sp);
        }
        break;
      }
      case 'glitcher_firewall': {
        const wallX = w * 0.48;
        this.drawDummy(ctx, dummyX, y, 'enemy', 1);
        this.drawHero(ctx, heroX, y, frame, false, 1, gCol);
        // Vertical firewall barrier
        ctx.fillStyle = 'rgba(163, 230, 53, 0.32)';
        ctx.strokeStyle = '#a3e635';
        ctx.lineWidth = 2.5;
        ctx.fillRect(wallX - 4, y - 42, 8, 44);
        ctx.strokeRect(wallX - 4, y - 42, 8, 44);
        const sx = dummyX - 14 - ((p * 1.4) % 1) * (dummyX - wallX - 18);
        ctx.fillStyle = '#ff3b5c';
        ctx.beginPath();
        ctx.arc(sx, midY, 4.5, 0, Math.PI * 2);
        ctx.fill();
        this.drawPopup(ctx, wallX, y - 48, 'BLOCKED', '#a3e635', (p * 1.4) % 1);
        break;
      }
    }
  }

  // ==================== 4. ALL 8 PVE CYBER-MODS ====================

  private renderPveScenario(
    ctx: CanvasRenderingContext2D,
    w: number,
    y: number,
    p: number,
    heroX: number,
    dummyX: number,
    color: string
  ): void {
    const midY = y - 16;
    const z1 = dummyX - 24;
    const z2 = dummyX + 18;
    const frame: 0 | 1 | 2 | 3 = p >= 0.22 && p <= 0.62 ? 3 : 0;

    switch (this.classId) {
      case 'brawler': {
        const hx = z1 - 40;
        this.drawDummy(ctx, z1, y, 'zombie', p > 0.4 ? 0.55 : 1, p > 0.38 && p < 0.48);
        this.drawDummy(ctx, z2, y, 'zombie', p > 0.4 ? 0.65 : 1, p > 0.38 && p < 0.48);
        this.drawHero(ctx, hx, y, frame, false, 1, color);
        if (p >= 0.3 && p <= 0.85) {
          const ap = (p - 0.3) / 0.55;
          this.drawSlashArc(ctx, hx + 12, midY, 42, -0.85, 0.85, '#ff7b29', 1 - ap * 0.6);
          const orbX = z1 - ap * (z1 - hx);
          ctx.fillStyle = '#22f59a';
          ctx.beginPath();
          ctx.arc(orbX, midY - 8, 4.5, 0, Math.PI * 2);
          ctx.fill();
          this.drawPopup(ctx, hx, y - 44, '+14% LIFESTEAL', '#22f59a', ap);
        }
        break;
      }
      case 'mech': {
        const allyX = heroX;
        const hx = w * 0.44;
        this.drawDummy(ctx, allyX, y, 'ally', 0.9, false, '+350 SHD');
        this.drawDummy(ctx, hx + 46, y, 'zombie', p > 0.45 ? 0.72 : 1, p > 0.45 && p < 0.55);
        this.drawHero(ctx, hx, y, 0, false, 1, color);
        if (p >= 0.32 && p <= 0.82) {
          const sp = (p - 0.32) / 0.5;
          ctx.strokeStyle = `rgba(56, 189, 248, ${1 - sp})`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(hx, y, 20 + sp * 95, 9 + sp * 26, 0, 0, Math.PI * 2);
          ctx.stroke();
          this.drawPopup(ctx, hx + 46, y - 44, 'THORNS 25%', '#fbbf24', sp);
        }
        break;
      }
      case 'medic': {
        const a1 = w * 0.5;
        const a2 = w * 0.76;
        this.drawDummy(ctx, a1, y, 'ally', p > 0.4 ? 0.92 : 0.55, false, '+735');
        this.drawDummy(ctx, a2, y, 'ally', p > 0.58 ? 0.82 : 0.55, false, '+30%');
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.2 && p < 0.48) {
          const bx = heroX + 18 + ((p - 0.2) / 0.28) * (a1 - heroX - 18);
          ctx.fillStyle = '#22f59a';
          ctx.beginPath();
          ctx.arc(bx, midY, 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (p >= 0.48) {
          const cp = (p - 0.48) / 0.42;
          this.drawLaserBeam(ctx, a1, midY, a2, midY, '#22f59a', 3, 1 - cp);
          this.drawPopup(ctx, a2, y - 44, 'CHAIN HEAL', '#22f59a', cp);
        }
        break;
      }
      case 'assassin': {
        const hx = p < 0.45 ? z1 - 32 : z1 - 32 + ((p - 0.45) / 0.4) * 56;
        this.drawDummy(ctx, z1, y, 'zombie', p > 0.35 ? 0 : 0.3, p > 0.32 && p < 0.42);
        this.drawDummy(ctx, z2 + 12, y, 'zombie', p > 0.75 ? 0.45 : 1, p > 0.72 && p < 0.82);
        this.drawHero(ctx, hx, y, 3, false, 1, color);
        if (p >= 0.35) {
          this.drawPopup(ctx, hx, y - 44, '+1.5 AMMO / RESET', '#c084fc', (p - 0.35) / 0.6);
        }
        break;
      }
      case 'hunter': {
        const z3 = dummyX + 42;
        this.drawDummy(ctx, z1 - 12, y, 'zombie', p > 0.32 ? 0.3 : 1, p > 0.28 && p < 0.4);
        this.drawDummy(ctx, z1 + 22, y, 'zombie', p > 0.34 ? 0.42 : 1, p > 0.3 && p < 0.42);
        this.drawDummy(ctx, z3, y, 'zombie', p > 0.36 ? 0.54 : 1, p > 0.32 && p < 0.44);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.26 && p <= 0.62) {
          const bp = (p - 0.26) / 0.36;
          this.drawLaserBeam(ctx, heroX + 20, midY, z3 + 8, midY, '#22e6ff', 5.5, 1 - bp * 0.7);
          this.drawPopup(ctx, z1 + 22, y - 44, '3× PIERCE', '#22e6ff', bp);
        }
        break;
      }
      case 'hazard': {
        if (p >= 0.42) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(dummyX, y, 48, 15, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        this.drawDummy(ctx, z1, y, 'zombie', p > 0.45 ? 0.55 : 1, p > 0.44 && p < 0.54);
        this.drawDummy(ctx, z2, y, 'zombie', p > 0.45 ? 0.6 : 1, p > 0.44 && p < 0.54);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p < 0.42) {
          const fp = p / 0.42;
          const bx = heroX + 16 + fp * (dummyX - heroX - 16);
          const by = midY - Math.sin(fp * Math.PI) * 44;
          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(bx, by, 6, 0, Math.PI * 2);
          ctx.fill();
        } else {
          this.drawPopup(ctx, dummyX, y - 44, '-30% SLOW + BURN', '#38bdf8', (p - 0.42) / 0.58);
        }
        break;
      }
      case 'jester': {
        this.drawDummy(ctx, z1, y, 'zombie', p > 0.4 ? 0.2 : 1, p > 0.36 && p < 0.48);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.22 && p < 0.42) {
          const bx = heroX + 18 + ((p - 0.22) / 0.2) * (z1 - heroX - 18);
          ctx.fillStyle = '#ff2ebd';
          ctx.beginPath();
          ctx.arc(bx, midY, 5, 0, Math.PI * 2);
          ctx.fill();
        } else if (p >= 0.42) {
          const sp = (p - 0.42) / 0.58;
          // Dropped medkit
          ctx.fillStyle = '#22f59a';
          ctx.fillRect(z1 - 6, y - 10, 12, 12);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(z1 - 4, y - 5, 8, 2);
          ctx.fillRect(z1 - 1, y - 8, 2, 8);
          this.drawPopup(ctx, z1, y - 44, 'CRIT 1.45× + DROP', '#fde047', sp);
        }
        break;
      }
      case 'glitcher': {
        this.drawDummy(ctx, z1 - 16, y, 'zombie', p > 0.45 ? 0.6 : 1, p > 0.44 && p < 0.54);
        this.drawDummy(ctx, z1 + 18, y, 'zombie', p > 0.5 ? 0.75 : 1, p > 0.48 && p < 0.58);
        this.drawDummy(ctx, z2 + 26, y, 'zombie', p > 0.54 ? 0.75 : 1, p > 0.52 && p < 0.62);
        this.drawHero(ctx, heroX, y, frame, false, 1, color);
        if (p >= 0.42 && p <= 0.85) {
          const ap = (p - 0.42) / 0.43;
          ctx.save();
          ctx.globalAlpha = 1 - ap;
          ctx.strokeStyle = '#a3e635';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(z1 - 16, midY);
          ctx.lineTo(z1, midY - 10);
          ctx.lineTo(z1 + 18, midY);
          ctx.lineTo(z2 + 6, midY - 8);
          ctx.lineTo(z2 + 26, midY);
          ctx.stroke();
          ctx.restore();
          this.drawPopup(ctx, z1 + 18, y - 44, 'EMP CHAIN ARC', '#a3e635', ap);
        }
        break;
      }
    }
  }
}
