import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { CLASSES, HORDE_AUGMENTS } from '../data/classes';
import { GADGETS } from '../data/gadgets';
import { TILE_SIZE, WORLD_HEIGHT } from '../data/maps';
import type {
  BrawlerState,
  ClassId,
  GameMode,
  GraphicsQuality,
  JesterBoxOutcome,
  SimulationEvent,
  TeamId,
  ZombieArchetype,
} from '../types';

export type SpriteTextureMap = Partial<Record<ClassId, Texture>>;
export interface SpriteAnimationFrames {
  idle: Texture;
  walkL: Texture;
  walkR: Texture;
  attack: Texture;
}
export type SpriteAnimationMap = Partial<Record<ClassId, SpriteAnimationFrames>>;
export type LightPoolEmitter = (
  x: number,
  y: number,
  radius: number,
  color: number,
  alpha: number
) => void;

interface BrawlerVisual {
  id: string;
  classId: ClassId;
  facingSign: number;
  walkDistance: number;
  dustCooldown: number;
  wasAttacking: boolean;
  attackSwingParity: 1 | -1;
  hoverPhase: number;
  burnEmitTimer: number;
  poisonEmitTimer: number;
  regenEmitTimer: number;
  afterimageTimer: number;
  displayHpPct: number;
  lastName: string;
  lastAmmoLabel: string;
  lastCoreLabel: string;
  lastTelegraphLabel: string;
  shadowSprite: Sprite;
  groundGfx: Graphics;
  bodyContainer: Container;
  sprite: Sprite;
  flashSprite: Sprite;
  auraGfx: Graphics;
  overheadContainer: Container;
  hudGfx: Graphics;
  nameText: Text;
  ammoText: Text;
  coreText: Text;
  telegraphGfx: Graphics;
  telegraphText: Text;
  targetTelegraphGfx: Graphics;
  /** 1 -> 0 impact squash timer (feet-anchored squash, then stretch). */
  impactT: number;
  /** 0..1 strength of the current impact. */
  impactMag: number;
  /** Remaining time of the solid white impact frame. */
  impactFrameT: number;
  /** 1 -> 0 directional hit lean. */
  leanT: number;
  /** -1..1 lean direction along the X axis (away from the attacker). */
  leanDir: number;
  /** True while the previous frame was flashing, for rising-edge detection. */
  wasFlashing: boolean;
}

interface PendingImpact {
  id: string;
  value: number;
}

interface AfterimageSlot {
  active: boolean;
  elapsed: number;
  duration: number;
  startAlpha: number;
  sprite: Sprite;
}

interface StepDust {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  elapsed: number;
  duration: number;
  size: number;
  color: number;
}

type StatusMoteKind = 'burn' | 'poison' | 'regen' | 'overcharge';

interface StatusMote {
  active: boolean;
  kind: StatusMoteKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  elapsed: number;
  duration: number;
  size: number;
  color: number;
}

const TEAM_BLUE_HEX = 0x22e6ff;
const TEAM_RED_HEX = 0xff3b5c;
const ZOMBIE_RING_HEX = 0x4ade80;
const BOSS_RING_HEX = 0xef4444;
const MAX_STEP_DUST = 56;
const MAX_STATUS_MOTES = 108;
const MAX_AFTERIMAGES = 24;

const SPRITE_HEIGHT_BY_CLASS: Record<ClassId, number> = {
  brawler: 86,
  mech: 95,
  medic: 83,
  assassin: 83,
  hunter: 85,
  hazard: 85,
  jester: 84,
  glitcher: 85,
};

/** Damage share of max HP that counts as a heavy hit (white impact frame + big squash). */
const HEAVY_HIT_FRACTION = 0.16;
const HEAVY_HIT_FLOOR = 40;
const IMPACT_LIGHT_SEC = 0.22;
const IMPACT_HEAVY_SEC = 0.3;
const IMPACT_FRAME_SEC = 0.06;

const ZOMBIE_SCALE: Record<ZombieArchetype, number> = {
  runner: 0.88,
  spitter: 1.0,
  brute: 1.28,
  boss: 1.55,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHex(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

function strokeArc(
  g: Graphics,
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
  style: { color: number; width: number; alpha: number; cap?: 'butt' | 'round' | 'square' },
  anticlockwise = false
): void {
  g.moveTo(cx + Math.cos(start) * r, cy + Math.sin(start) * r)
    .arc(cx, cy, r, start, end, anticlockwise)
    .stroke(style);
}

export class EntityLayer {
  public readonly groundFxContainer = new Container();
  public readonly overheadContainer = new Container();
  private readonly ySortContainer: Container;

  private readonly shadowContainer = new Container();
  private readonly dustGfx = new Graphics();
  private readonly dustPool: StepDust[] = [];
  private dustCursor = 0;

  private readonly statusMoteGfx = new Graphics();
  private readonly statusMotePool: StatusMote[] = [];
  private statusMoteCursor = 0;
  private readonly afterimagePool: AfterimageSlot[] = [];
  private afterimageCursor = 0;
  private readonly activeIds = new Set<string>();
  private readonly hexPts: number[] = new Array(12).fill(0);
  private readonly pendingImpacts: PendingImpact[] = [];
  private readonly brawlerById = new Map<string, BrawlerState>();

  private textures: SpriteTextureMap = {};
  private animTextures: SpriteAnimationMap = {};
  private shadowTexture: Texture = Texture.EMPTY;
  private quality: GraphicsQuality = 'high';
  private visuals = new Map<string, BrawlerVisual>();

  constructor(ySortContainer: Container) {
    this.ySortContainer = ySortContainer;
    this.groundFxContainer.label = 'EntityGroundFxLayer';
    this.overheadContainer.label = 'EntityOverheadLayer';
    this.shadowContainer.label = 'EntityShadowLayer';

    this.groundFxContainer.addChild(this.shadowContainer, this.dustGfx);
    this.statusMoteGfx.blendMode = 'add';
    this.overheadContainer.addChild(this.statusMoteGfx);

    for (let i = 0; i < MAX_STEP_DUST; i++) {
      this.dustPool.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        elapsed: 0,
        duration: 0.35,
        size: 4,
        color: 0x94a3b8,
      });
    }

    for (let i = 0; i < MAX_STATUS_MOTES; i++) {
      this.statusMotePool.push({
        active: false,
        kind: 'burn',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        elapsed: 0,
        duration: 0.45,
        size: 3,
        color: 0xff7b29,
      });
    }

    for (let i = 0; i < MAX_AFTERIMAGES; i++) {
      const sprite = new Sprite(Texture.EMPTY);
      sprite.anchor.set(0.5, 0.93);
      sprite.visible = false;
      this.ySortContainer.addChild(sprite);
      this.afterimagePool.push({
        active: false,
        elapsed: 0,
        duration: 0.22,
        startAlpha: 0.42,
        sprite,
      });
    }
  }

  /**
   * Feed sim events in so heavy hits can trigger the white impact frame, the feet-anchored
   * squash and the directional lean. Light hits are detected from `hitFlashTimer` instead.
   */
  public pushEvents(events: readonly SimulationEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'hit' && ev.brawlerId) {
        this.pendingImpacts.push({ id: ev.brawlerId, value: ev.value ?? 0 });
      }
    }
  }

  public setShadowTexture(tex: Texture): void {
    this.shadowTexture = tex;
    for (const v of this.visuals.values()) {
      v.shadowSprite.texture = tex;
    }
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    if (quality === 'low') {
      for (let i = 0; i < MAX_AFTERIMAGES; i++) {
        this.afterimagePool[i].active = false;
        this.afterimagePool[i].sprite.visible = false;
      }
    }
  }

  public setTextures(textures: SpriteTextureMap): void {
    this.textures = textures;
    for (const v of this.visuals.values()) {
      const tex = this.animTextures[v.classId]?.idle ?? this.textures[v.classId];
      if (tex && v.sprite.texture !== tex) {
        v.sprite.texture = tex;
        v.flashSprite.texture = tex;
      }
    }
  }

  public setAnimationTextures(anims: SpriteAnimationMap): void {
    this.animTextures = anims;
    for (const v of this.visuals.values()) {
      const tex = this.animTextures[v.classId]?.idle ?? this.textures[v.classId];
      if (tex && v.sprite.texture !== tex) {
        v.sprite.texture = tex;
        v.flashSprite.texture = tex;
      }
    }
  }

  private resolveFrameTexture(
    classId: ClassId,
    isMoving: boolean,
    walkDistance: number,
    atkTimer: number,
    atkNorm: number
  ): Texture {
    const anim = this.animTextures[classId];
    if (!anim) {
      return this.textures[classId] ?? Texture.EMPTY;
    }
    if (atkTimer > 0.005) {
      // Mech holds windup frame during initial 25% pullback, then snaps to power-cleave pose
      if (classId === 'mech' && atkNorm > 0.75) {
        return anim.walkR;
      }
      return anim.attack;
    }
    if (isMoving) {
      const phase = Math.floor((walkDistance * 0.075) % 4);
      if (phase === 0) return anim.walkL;
      if (phase === 2) return anim.walkR;
      return anim.idle;
    }
    return anim.idle;
  }

  private spawnAfterimage(
    tex: Texture,
    x: number,
    y: number,
    scaleX: number,
    scaleY: number,
    rot: number,
    skewX: number,
    tint: number,
    startAlpha = 0.42
  ): void {
    if (this.quality === 'low' || tex === Texture.EMPTY) return;
    const slot = this.afterimagePool[this.afterimageCursor];
    this.afterimageCursor = (this.afterimageCursor + 1) % MAX_AFTERIMAGES;
    slot.active = true;
    slot.elapsed = 0;
    slot.duration = 0.22;
    slot.startAlpha = startAlpha;
    const s = slot.sprite;
    if (s.texture !== tex) s.texture = tex;
    s.position.set(x, y);
    s.scale.set(scaleX, scaleY);
    s.rotation = rot;
    s.skew.set(skewX, 0);
    s.tint = tint;
    s.alpha = startAlpha;
    s.zIndex = Math.max(0, y - 4);
    s.visible = true;
  }

  private updateAfterimages(dt: number): void {
    for (let i = 0; i < MAX_AFTERIMAGES; i++) {
      const slot = this.afterimagePool[i];
      if (!slot.active) continue;
      slot.elapsed += dt;
      if (slot.elapsed >= slot.duration) {
        slot.active = false;
        slot.sprite.visible = false;
        continue;
      }
      const t = slot.elapsed / slot.duration;
      slot.sprite.alpha = slot.startAlpha * (1 - t);
    }
  }

  private spawnStepDust(x: number, y: number, vx: number, vy: number, classId: ClassId): void {
    if (this.quality === 'low') return;
    const d = this.dustPool[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % MAX_STEP_DUST;
    d.active = true;
    d.x = x + (Math.random() - 0.5) * 12;
    d.y = y + 2 + (Math.random() - 0.5) * 4;
    d.vx = -vx * 0.14 + (Math.random() - 0.5) * 20;
    d.vy = -vy * 0.14 - 8 - Math.random() * 10;
    d.elapsed = 0;
    switch (classId) {
      case 'brawler':
        d.duration = 0.36;
        d.size = 6.2;
        d.color = Math.random() > 0.35 ? 0x94a3b8 : 0xff7b29;
        break;
      case 'mech':
        d.duration = 0.4;
        d.size = 7.4;
        d.color = Math.random() > 0.45 ? 0x38bdf8 : 0xfde047;
        break;
      case 'medic':
        d.duration = 0.3;
        d.size = 4.0;
        d.color = 0x22f59a;
        break;
      case 'assassin':
        d.duration = 0.28;
        d.size = 4.8;
        d.color = 0xc084fc;
        break;
      case 'hunter':
        d.duration = 0.26;
        d.size = 3.4;
        d.color = 0x64748b;
        break;
      case 'hazard':
        d.duration = 0.34;
        d.size = 5.0;
        d.color = Math.random() > 0.4 ? 0xff7b29 : 0xfde047;
        break;
      case 'jester':
        d.duration = 0.28;
        d.size = 4.5;
        d.color = Math.random() > 0.3 ? 0xff2ebd : 0x22e6ff;
        break;
      case 'glitcher':
        d.duration = 0.3;
        d.size = 4.2;
        d.color = 0x22e6ff;
        break;
    }
  }

  private updateStepDust(dt: number): void {
    const g = this.dustGfx;
    g.clear();
    if (this.quality === 'low') return;
    for (let i = 0; i < MAX_STEP_DUST; i++) {
      const d = this.dustPool[i];
      if (!d.active) continue;
      d.elapsed += dt;
      if (d.elapsed >= d.duration) {
        d.active = false;
        continue;
      }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      const t = d.elapsed / d.duration;
      const alpha = (1 - t) * 0.48;
      const rx = d.size * (0.7 + t * 0.85);
      const ry = rx * 0.55;
      g.ellipse(d.x, d.y, rx, ry).fill({ color: d.color, alpha });
    }
  }

  private spawnStatusMote(x: number, y: number, kind: StatusMoteKind): void {
    const m = this.statusMotePool[this.statusMoteCursor];
    this.statusMoteCursor = (this.statusMoteCursor + 1) % MAX_STATUS_MOTES;
    m.active = true;
    m.kind = kind;
    m.x = x + (Math.random() - 0.5) * 30;
    m.y = y - 10 - Math.random() * 28;
    m.vx = (Math.random() - 0.5) * 20;
    m.vy =
      kind === 'burn'
        ? -48 - Math.random() * 24
        : kind === 'overcharge'
          ? -54 - Math.random() * 22
          : kind === 'poison'
            ? -30 - Math.random() * 18
            : -36 - Math.random() * 16;
    m.elapsed = 0;
    m.duration = kind === 'burn' || kind === 'overcharge' ? 0.36 : 0.48;
    m.size =
      kind === 'burn'
        ? 2.6 + Math.random() * 1.4
        : kind === 'overcharge'
          ? 3.0 + Math.random() * 1.4
          : kind === 'poison'
            ? 2.8 + Math.random() * 1.2
            : 3.2;
    m.color =
      kind === 'burn'
        ? Math.random() > 0.35
          ? 0xff7b29
          : 0xfde047
        : kind === 'overcharge'
          ? Math.random() > 0.4
            ? 0xfacc15
            : 0x38bdf8
          : kind === 'poison'
            ? Math.random() > 0.3
              ? 0x22c55e
              : 0xc084fc
            : 0x22f59a;
  }

  private updateStatusMotes(dt: number): void {
    const g = this.statusMoteGfx;
    g.clear();
    for (let i = 0; i < MAX_STATUS_MOTES; i++) {
      const m = this.statusMotePool[i];
      if (!m.active) continue;
      m.elapsed += dt;
      if (m.elapsed >= m.duration) {
        m.active = false;
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      const t = m.elapsed / m.duration;
      const alpha = (1 - t) * 0.92;
      if (m.kind === 'regen') {
        const s = m.size * (1 - t * 0.35);
        g.rect(m.x - s * 0.35, m.y - s, s * 0.7, s * 2)
          .rect(m.x - s, m.y - s * 0.35, s * 2, s * 0.7)
          .fill({ color: m.color, alpha });
      } else if (m.kind === 'overcharge') {
        const s = m.size * (1 - t * 0.45);
        g.moveTo(m.x, m.y - s * 1.6)
          .lineTo(m.x - s * 0.7, m.y)
          .lineTo(m.x + s * 0.6, m.y + s * 0.1)
          .lineTo(m.x - s * 0.2, m.y + s * 1.6)
          .stroke({ color: m.color, width: 1.8, alpha, cap: 'round' });
      } else if (m.kind === 'burn') {
        const r = m.size * (1 - t * 0.5);
        g.circle(m.x, m.y, r).fill({ color: m.color, alpha });
      } else {
        const r = m.size * (0.85 - t * 0.4);
        g.ellipse(m.x, m.y, r * 0.85, r * 1.25).fill({ color: m.color, alpha });
      }
    }
  }

  /** Push direction (-1..1 along X) away from whoever last damaged this brawler. */
  private resolveLeanDir(b: BrawlerState): number {
    const src = b.lastDamagedBy ? this.brawlerById.get(b.lastDamagedBy) : undefined;
    if (!src) return 0;
    return clamp((b.x - src.x) / 24, -1, 1);
  }

  public update(
    brawlers: BrawlerState[],
    alpha: number,
    viewerTeam: TeamId,
    elapsed: number,
    dt = 1 / 60,
    mode: GameMode = 'core_grab',
    emitLightPool?: LightPoolEmitter,
    bossEnraged = false
  ): void {
    this.activeIds.clear();
    this.brawlerById.clear();
    for (let i = 0; i < brawlers.length; i++) {
      this.brawlerById.set(brawlers[i].id, brawlers[i]);
    }
    this.updateStepDust(dt);
    this.updateStatusMotes(dt);
    this.updateAfterimages(dt);

    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      this.activeIds.add(b.id);

      let vis = this.visuals.get(b.id);
      if (!vis) {
        vis = this.createBrawlerVisual(b);
        this.visuals.set(b.id, vis);
      }

      if (vis.classId !== b.classId) {
        vis.classId = b.classId;
      }

      const hiddenEnemy = b.team !== viewerTeam && !b.visibleToEnemy;
      const shouldShow = b.alive && !hiddenEnemy;

      vis.shadowSprite.visible = shouldShow;
      vis.groundGfx.visible = shouldShow;
      vis.bodyContainer.visible = shouldShow;
      vis.overheadContainer.visible = shouldShow;
      vis.targetTelegraphGfx.visible = false;

      if (!shouldShow) {
        vis.displayHpPct = clamp(b.hp / Math.max(1, b.maxHp), 0, 1);
        continue;
      }

      // Snap if respawned / teleported a huge distance (> 5 tiles)
      const jumpDistSq = (b.x - b.prevX) ** 2 + (b.y - b.prevY) ** 2;
      const useLerp = jumpDistSq < (TILE_SIZE * 5) ** 2;
      const rx = useLerp ? lerp(b.prevX, b.x, alpha) : b.x;
      const ry = useLerp ? lerp(b.prevY, b.y, alpha) : b.y;

      // Parabolic Jump Pad airborne state
      const isAirborne = b.jumpAirTimer > 0 && b.jumpDuration > 0;
      let airArc = 0;
      let airHeightPx = 0;
      let airScale = 1;
      let airTilt = 0;
      if (isAirborne) {
        const airProgress = clamp(1 - b.jumpAirTimer / Math.max(0.1, b.jumpDuration), 0, 1);
        airArc = Math.sin(airProgress * Math.PI);
        airHeightPx = airArc * 94;
        airScale = 1 + airArc * 0.34;
        const launchDx = b.jumpTargetX - b.jumpStartX;
        airTilt = Math.sign(launchDx || 1) * (0.5 - airProgress) * 0.24;
      }

      const isStealthed = b.inBush || b.invisTimer > 0;
      const entityAlpha = isStealthed ? 0.5 : 1.0;

      // Impact juice: feet-anchored squash & stretch, directional lean, white impact frame.
      const flashing = b.hitFlashTimer > 0.005;
      if (flashing && !vis.wasFlashing) {
        let heavy = false;
        for (let k = this.pendingImpacts.length - 1; k >= 0; k--) {
          if (this.pendingImpacts[k].id === b.id) {
            heavy = this.pendingImpacts[k].value >= Math.max(HEAVY_HIT_FLOOR, b.maxHp * HEAVY_HIT_FRACTION);
            break;
          }
        }
        vis.impactT = 1;
        vis.impactMag = heavy ? 1 : 0.6;
        if (heavy) vis.impactFrameT = IMPACT_FRAME_SEC;
        vis.leanT = 1;
        vis.leanDir = this.resolveLeanDir(b);
      }
      vis.wasFlashing = flashing;

      const impactPhase = vis.impactT > 0 ? 1 - vis.impactT : 1;
      const impactOsc =
        vis.impactT > 0 ? Math.sin(impactPhase * Math.PI * 2.2) * (1 - impactPhase) * vis.impactMag : 0;
      const impactScaleX = 1 + impactOsc * 0.26;
      const impactScaleY = 1 - impactOsc * 0.24;
      const leanCurve = vis.leanT * vis.leanT;
      const leanRot = vis.leanDir * 0.18 * leanCurve;
      const leanSkew = vis.leanDir * 0.14 * leanCurve;

      if (vis.impactT > 0) {
        vis.impactT = Math.max(
          0,
          vis.impactT - dt / (vis.impactMag > 0.8 ? IMPACT_HEAVY_SEC : IMPACT_LIGHT_SEC)
        );
      }
      if (vis.leanT > 0) vis.leanT = Math.max(0, vis.leanT - dt / 0.26);
      if (vis.impactFrameT > 0) vis.impactFrameT = Math.max(0, vis.impactFrameT - dt);

      // Facing direction with hysteresis to avoid flipping on vertical aim
      const attackAngle = b.attackAnimAngle ?? b.aimAngle;
      const activeFacingAngle = b.attackAnimTimer > 0 ? attackAngle : b.aimAngle;
      const cosAim = Math.cos(activeFacingAngle);
      if (cosAim < -0.18) vis.facingSign = -1;
      else if (cosAim > 0.18) vis.facingSign = 1;

      // Personalized walk gait per class + smooth breathing idle (zero allocation)
      const speedSq = b.vx * b.vx + b.vy * b.vy;
      const isMoving = !isAirborne && speedSq > 140;
      const speed = isMoving ? Math.sqrt(speedSq) : 0;
      const moveAngle = isMoving ? Math.atan2(b.vy, b.vx) : b.aimAngle;
      if (isMoving) {
        vis.walkDistance += speed * dt;
        vis.dustCooldown -= dt;
        if (vis.dustCooldown <= 0) {
          this.spawnStepDust(rx, ry, b.vx, b.vy, b.classId);
          vis.dustCooldown =
            b.classId === 'jester'
              ? 0.085
              : b.classId === 'assassin'
                ? 0.095
                : b.classId === 'mech'
                  ? 0.24
                  : b.classId === 'hunter'
                    ? 0.22
                    : 0.145;
        }
      } else {
        vis.dustCooldown = 0;
      }

      const breathWave = Math.sin(elapsed * 3.1 + vis.hoverPhase);
      let walkOffsetX = 0;
      let walkBounce = breathWave * 1.1;
      let walkTilt = 0;
      let walkSkewX = 0;
      let strideSquashX = 1 - breathWave * 0.018;
      let strideSquashY = 1 + breathWave * 0.022;

      if (isMoving) {
        switch (b.classId) {
          case 'brawler': {
            const p = vis.walkDistance * 0.15;
            walkBounce = Math.abs(Math.sin(p)) * 6.5;
            walkTilt = Math.sin(p) * 0.14;
            strideSquashX = 1 - Math.sin(p * 2) * 0.055;
            strideSquashY = 1 + Math.sin(p * 2) * 0.065;
            break;
          }
          case 'mech': {
            const p = vis.walkDistance * 0.095;
            const lift = Math.abs(Math.sin(p));
            walkBounce = lift * 4.2;
            walkTilt = Math.sin(p) * 0.065;
            if (lift < 0.28) {
              strideSquashX = 1.09;
              strideSquashY = 0.91;
            } else {
              strideSquashX = 0.97;
              strideSquashY = 1.03;
            }
            break;
          }
          case 'medic': {
            walkBounce = 2.6 + Math.sin(elapsed * 6.5 + vis.hoverPhase) * 2.0;
            walkTilt = Math.cos(moveAngle) * 0.04;
            strideSquashY = 1 + Math.sin(elapsed * 6.5 + vis.hoverPhase) * 0.025;
            break;
          }
          case 'assassin': {
            const p = vis.walkDistance * 0.17;
            walkBounce = Math.abs(Math.sin(p)) * 2.8;
            const leanDir = Math.cos(moveAngle);
            walkTilt = leanDir * 0.14 + Math.sin(p) * 0.04;
            walkSkewX = -leanDir * 0.16;
            strideSquashX = 1.06;
            strideSquashY = 0.92;
            break;
          }
          case 'hunter': {
            const p = vis.walkDistance * 0.115;
            walkBounce = Math.abs(Math.sin(p)) * 1.8;
            walkTilt = Math.cos(moveAngle) * 0.07;
            break;
          }
          case 'hazard': {
            const p = vis.walkDistance * 0.125;
            walkBounce = Math.abs(Math.sin(p)) * 4.2;
            walkTilt = Math.sin(p) * 0.135;
            strideSquashX = 1.04 - Math.sin(p * 2) * 0.03;
            strideSquashY = 0.96 + Math.sin(p * 2) * 0.035;
            break;
          }
          case 'jester': {
            const p = vis.walkDistance * 0.11;
            const carve = Math.sin(p);
            walkOffsetX = carve * 4.6;
            walkBounce = 1.8 + Math.abs(carve) * 2.6;
            walkTilt = carve * 0.17;
            walkSkewX = -carve * 0.1;
            strideSquashX = 1 - Math.abs(carve) * 0.04;
            strideSquashY = 1 + Math.abs(carve) * 0.04;
            break;
          }
          case 'glitcher': {
            walkBounce = 5.5 + Math.sin(elapsed * 5.2 + vis.hoverPhase) * 3.0;
            const glitchGate = Math.sin(elapsed * 43 + vis.hoverPhase);
            walkOffsetX = glitchGate > 0.92 ? Math.sin(elapsed * 97) * 3.5 : 0;
            walkTilt = Math.cos(moveAngle) * 0.045;
            break;
          }
        }
      } else if (b.classId === 'glitcher') {
        walkBounce = 4.2 + Math.sin(elapsed * 3.8 + vis.hoverPhase) * 2.2;
      }

      // Zombie erratic twitch offset
      if (b.isZombie && Math.sin(elapsed * 31 + vis.hoverPhase) > 0.94) {
        walkOffsetX += Math.sin(elapsed * 89 + vis.hoverPhase) * 2.4;
      }

      // Track attack swing edge to alternate left/right punch & slash parity
      const atkTimer = b.attackAnimTimer ?? 0;
      const isAttacking = atkTimer > 0.005;
      if (isAttacking && !vis.wasAttacking) {
        vis.attackSwingParity = vis.attackSwingParity === 1 ? -1 : 1;
      }
      vis.wasAttacking = isAttacking;

      const atkDur = Math.max(0.24, Math.min(0.45, CLASSES[b.classId].attackCooldownSec * 0.85));
      const atkNorm = atkTimer > 0 ? clamp(atkTimer / atkDur, 0, 1) : 0;
      const atkWave = Math.sin(atkNorm * Math.PI);

      const isJesterSlash = b.classId === 'jester' && b.jesterMode === 'slash';
      const isMeleeClass =
        b.classId === 'brawler' ||
        b.classId === 'mech' ||
        b.classId === 'assassin' ||
        isJesterSlash;

      let lungeMag = 0;
      let attackStretchX = 1;
      let attackStretchY = 1;
      let attackTilt = 0;
      let attackSkewX = 0;

      if (atkTimer > 0) {
        if (b.classId === 'brawler') {
          lungeMag = 15 * atkWave;
          attackStretchX = 1 + 0.16 * atkWave;
          attackStretchY = 1 - 0.08 * atkWave;
          attackTilt = vis.attackSwingParity * 0.22 * atkWave;
          attackSkewX = vis.attackSwingParity * 0.12 * atkWave;
        } else if (b.classId === 'mech') {
          const sweep = atkNorm > 0.65 ? -(atkNorm - 0.65) * 2.2 : (0.65 - atkNorm) * 1.54;
          lungeMag = sweep * 12;
          attackTilt = (sweep > 0 ? 0.28 : -0.18) * (vis.facingSign || 1);
          attackStretchX = 1 + 0.14 * Math.max(0, sweep);
          attackStretchY = 1 - 0.08 * Math.max(0, sweep);
          if (atkNorm <= 0.65 && atkNorm > 0.52 && vis.dustCooldown <= 0) {
            this.spawnStepDust(rx + Math.cos(attackAngle) * 18, ry + Math.sin(attackAngle) * 12, 0, 0, 'mech');
            vis.dustCooldown = 0.2;
          }
        } else if (b.classId === 'assassin') {
          lungeMag = 12 * atkWave;
          attackTilt = vis.attackSwingParity * 0.22 * atkWave;
          attackSkewX = vis.attackSwingParity * 0.14 * atkWave;
          attackStretchX = 1 + 0.15 * atkWave;
          attackStretchY = 1 - 0.08 * atkWave;
        } else if (b.classId === 'medic') {
          lungeMag = 6 * atkWave;
          attackStretchX = 1 + 0.08 * atkWave;
          attackStretchY = 1 + 0.06 * atkWave;
          attackTilt = Math.cos(attackAngle) * 0.09 * atkWave;
        } else if (b.classId === 'hazard') {
          const pitch = atkNorm > 0.6 ? -(atkNorm - 0.6) * 2 : (0.6 - atkNorm) * 1.4;
          lungeMag = pitch * 6;
          attackTilt = (pitch > 0 ? 0.16 : -0.14) * (vis.facingSign || 1);
          attackStretchY = 1 + 0.08 * atkWave;
        } else if (b.classId === 'glitcher') {
          lungeMag = 4 * atkWave;
          walkOffsetX += Math.sin(elapsed * 95) * 2.5 * atkWave;
          attackStretchX = 1 + 0.08 * atkWave;
        } else if (isJesterSlash) {
          lungeMag = 12 * atkWave;
          attackTilt = Math.sin(atkNorm * Math.PI * 1.35) * 0.36 * vis.attackSwingParity;
          attackStretchX = 1 + 0.16 * atkWave;
          attackStretchY = 1 - 0.06 * atkWave;
        } else {
          lungeMag = -8.5 * atkWave;
          attackStretchX = 1 - 0.1 * atkWave;
          attackStretchY = 1 + 0.11 * atkWave;
          attackTilt = Math.cos(attackAngle) * -0.12 * atkWave;
        }
      }

      // Select animated frame texture (idle / walkL / walkR / attack)
      const frameTex = this.resolveFrameTexture(
        b.classId,
        isMoving,
        vis.walkDistance,
        atkTimer,
        atkNorm
      );
      if (frameTex !== Texture.EMPTY && vis.sprite.texture !== frameTex) {
        vis.sprite.texture = frameTex;
        vis.flashSprite.texture = frameTex;
      }

      const lungeX = Math.cos(attackAngle) * lungeMag;
      const lungeY = Math.sin(attackAngle) * lungeMag;

      const superTimer = b.superAnimTimer ?? 0;
      const superNorm = superTimer > 0 ? clamp(superTimer / 0.45, 0, 1) : 0;
      const superPop = superTimer > 0 ? 1 + Math.sin(superNorm * Math.PI) * 0.22 : 1;
      const superSpinTilt =
        superTimer > 0 && (b.classId === 'brawler' || b.classId === 'mech')
          ? Math.sin(superNorm * Math.PI * 3) * 0.22
          : 0;

      // Cyber-Zombie archetype scale multiplier (zero extra sprite textures!)
      const zombieScale = b.isZombie && b.zombieArchetype ? ZOMBIE_SCALE[b.zombieArchetype] : 1;
      const baseSize = (SPRITE_HEIGHT_BY_CLASS[b.classId] ?? 76) * zombieScale;
      const texW = Math.max(1, vis.sprite.texture.width || 160);
      const texH = Math.max(1, vis.sprite.texture.height || 160);
      const uniformScaleX =
        (baseSize / texW) * strideSquashX * attackStretchX * superPop * airScale * impactScaleX;
      const uniformScaleY =
        (baseSize / texH) * strideSquashY * attackStretchY * superPop * airScale * impactScaleY;

      const spritePosX = walkOffsetX + lungeX;
      const spritePosY = -walkBounce + lungeY - airHeightPx;
      const spriteRot = walkTilt + attackTilt + superSpinTilt + airTilt + leanRot;
      const spriteSkew = walkSkewX + attackSkewX + leanSkew;

      // Pooled shadow afterimage trail for Assassin dashes/attacks & high-speed boosts
      const wantAfterimage =
        !b.isZombie &&
        !isStealthed &&
        ((b.classId === 'assassin' && (isAttacking || speedSq > 26000 || (b.dashTimer ?? 0) > 0)) ||
          b.speedBuffTimer > 0);
      if (wantAfterimage) {
        vis.afterimageTimer -= dt;
        if (vis.afterimageTimer <= 0) {
          this.spawnAfterimage(
            vis.sprite.texture,
            rx + spritePosX,
            ry + spritePosY,
            uniformScaleX * vis.facingSign,
            uniformScaleY,
            spriteRot,
            spriteSkew,
            b.classId === 'assassin' ? 0xc084fc : 0x38bdf8,
            b.classId === 'assassin' ? 0.46 : 0.28
          );
          vis.afterimageTimer = b.classId === 'assassin' ? 0.045 : 0.075;
        }
      } else {
        vis.afterimageTimer = 0;
      }

      vis.sprite.scale.set(uniformScaleX * vis.facingSign, uniformScaleY);
      vis.sprite.skew.set(spriteSkew, 0);
      vis.sprite.rotation = spriteRot;
      vis.sprite.position.set(spritePosX, spritePosY);
      vis.sprite.alpha = entityAlpha;

      // Crisp pure-white hit-flash overlay (zero GPU filters!); heavy hits get one solid
      // white impact frame, slightly oversized, for ~60 ms.
      const hasHitFlash = b.hitFlashTimer > 0.005;
      const impactFrame = vis.impactFrameT > 0;
      vis.flashSprite.visible = hasHitFlash || impactFrame;
      if (hasHitFlash || impactFrame) {
        const pop = impactFrame ? 1.06 : 1;
        vis.flashSprite.scale.set(uniformScaleX * vis.facingSign * pop, uniformScaleY * pop);
        vis.flashSprite.skew.set(spriteSkew, 0);
        vis.flashSprite.rotation = spriteRot;
        vis.flashSprite.position.set(spritePosX, spritePosY);
        vis.flashSprite.alpha = impactFrame
          ? 1
          : Math.min(0.92, (b.hitFlashTimer / 0.1) * 0.92) * entityAlpha;
      }

      // Status / Zombie tint composition
      if (hasHitFlash) {
        vis.sprite.tint = 0xffffff;
      } else if (b.stunTimer > 0) {
        vis.sprite.tint = 0xfef08a;
      } else if (b.burnTimer > 0) {
        vis.sprite.tint = Math.sin(elapsed * 26) > 0 ? 0xff9d5c : 0xffbe7b;
      } else if (b.poisonTimer > 0) {
        vis.sprite.tint = 0x86efac;
      } else if (b.overchargeTimer > 0) {
        vis.sprite.tint = Math.sin(elapsed * 16) > 0 ? 0xfef08a : 0xe0f2fe;
      } else if (b.isZombie) {
        vis.sprite.tint =
          b.zombieArchetype === 'boss'
            ? 0xff7088
            : b.zombieArchetype === 'spitter'
              ? 0x7df99b
              : b.zombieArchetype === 'brute'
                ? 0xc0a0ff
                : 0x92f285;
      } else if (superTimer > 0) {
        vis.sprite.tint = 0xe0f2fe;
      } else {
        vis.sprite.tint = 0xffffff;
      }

      // Emit Burn / Poison / Regen / Overcharge status motes
      if (b.burnTimer > 0) {
        vis.burnEmitTimer -= dt;
        if (vis.burnEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry - airHeightPx, 'burn');
          vis.burnEmitTimer = 0.08;
        }
      } else {
        vis.burnEmitTimer = 0;
      }

      if (b.poisonTimer > 0) {
        vis.poisonEmitTimer -= dt;
        if (vis.poisonEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry - airHeightPx, 'poison');
          vis.poisonEmitTimer = 0.1;
        }
      } else {
        vis.poisonEmitTimer = 0;
      }

      if (b.overchargeTimer > 0) {
        vis.regenEmitTimer -= dt;
        if (vis.regenEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry - airHeightPx, 'overcharge');
          vis.regenEmitTimer = 0.09;
        }
      } else if (b.isRegenerating) {
        vis.regenEmitTimer -= dt;
        if (vis.regenEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry - airHeightPx, 'regen');
          vis.regenEmitTimer = 0.12;
        }
      } else {
        vis.regenEmitTimer = 0;
      }

      // Position Y-sorted body container (elevate above walls when soaring on Jump Pad)
      vis.bodyContainer.position.set(rx, ry);
      vis.bodyContainer.zIndex = isAirborne ? WORLD_HEIGHT + 200 + ry * 0.01 : ry;

      // Ground contact shadow (shrinks & softens when airborne!)
      const shadowScale = zombieScale * (1 - airArc * 0.42);
      vis.shadowSprite.position.set(rx, ry + 3);
      vis.shadowSprite.width = 44 * shadowScale;
      vis.shadowSprite.height = 20 * shadowScale;
      vis.shadowSprite.alpha = (0.64 * (1 - airArc * 0.55)) * entityAlpha;

      // Ground team neon ring + directional aim chevron + mode rings + player anchor
      this.drawGroundRing(
        vis.groundGfx,
        b,
        rx,
        ry,
        entityAlpha,
        elapsed,
        zombieScale,
        mode,
        isAirborne,
        bossEnraged
      );

      // Dynamic additive radial light pool beneath live unit (single batched draw call!)
      if (emitLightPool && !isStealthed) {
        const poolColor = b.overchargeTimer > 0
          ? 0xfacc15
          : b.isZombie
            ? b.zombieArchetype === 'boss'
              ? bossEnraged
                ? 0xff2b4a
                : BOSS_RING_HEX
              : ZOMBIE_RING_HEX
            : b.isPlayer
              ? 0x38bdf8
              : b.team === 'blue'
                ? TEAM_BLUE_HEX
                : TEAM_RED_HEX;
        const poolRadius = b.zombieArchetype === 'boss' ? 84 : b.overchargeTimer > 0 ? 58 : b.isPlayer ? 56 : 42;
        const poolAlpha = b.zombieArchetype === 'boss' ? 0.36 : b.overchargeTimer > 0 ? 0.32 : b.isPlayer ? 0.28 : 0.16;
        emitLightPool(rx, ry, poolRadius, poolColor, poolAlpha * (1 - airArc * 0.5));
      }

      // Shield / Overcharge / Stun / Zombie / Muzzle / Carrier Beacon auras
      this.drawBodyAuras(
        vis.auraGfx,
        b,
        elapsed,
        entityAlpha,
        attackAngle,
        atkNorm,
        superNorm,
        isMeleeClass,
        vis.attackSwingParity,
        vis.hoverPhase,
        airHeightPx,
        zombieScale,
        mode,
        bossEnraged
      );

      // Overhead HP + drain bar + shield + ammo + super bar + mode badges (Bounty ★ / Core ◆)
      this.drawOverheadHud(vis, b, rx, ry - airHeightPx, baseSize, elapsed, dt, entityAlpha, mode);
    }

    // Remove departed entities
    for (const [id, vis] of this.visuals.entries()) {
      if (!this.activeIds.has(id)) {
        vis.shadowSprite.removeFromParent();
        vis.shadowSprite.destroy();
        vis.groundGfx.removeFromParent();
        vis.groundGfx.destroy();
        vis.bodyContainer.removeFromParent();
        vis.bodyContainer.destroy({ children: true });
        vis.overheadContainer.removeFromParent();
        vis.overheadContainer.destroy({ children: true });
        vis.targetTelegraphGfx.removeFromParent();
        vis.targetTelegraphGfx.destroy();
        this.visuals.delete(id);
      }
    }

    this.pendingImpacts.length = 0;
  }

  private createBrawlerVisual(b: BrawlerState): BrawlerVisual {
    const shadowSprite = new Sprite(this.shadowTexture);
    shadowSprite.anchor.set(0.5);
    this.shadowContainer.addChild(shadowSprite);

    const groundGfx = new Graphics();
    this.groundFxContainer.addChild(groundGfx);

    const bodyContainer = new Container();
    const tex = this.animTextures[b.classId]?.idle ?? this.textures[b.classId] ?? Texture.EMPTY;
    const sprite = new Sprite(tex);
    sprite.anchor.set(0.5, 0.93);
    const baseSize = SPRITE_HEIGHT_BY_CLASS[b.classId] ?? 76;
    sprite.width = baseSize;
    sprite.height = baseSize;

    const flashSprite = new Sprite(tex);
    flashSprite.anchor.set(0.5, 0.93);
    flashSprite.blendMode = 'add';
    flashSprite.tint = 0xffffff;
    flashSprite.visible = false;

    const auraGfx = new Graphics();
    auraGfx.blendMode = 'add';

    bodyContainer.addChild(sprite, flashSprite, auraGfx);
    this.ySortContainer.addChild(bodyContainer);

    const overheadContainer = new Container();
    const hudGfx = new Graphics();
    const nameText = new Text({
      text: b.name,
      style: {
        fontFamily: 'Rajdhani, sans-serif',
        fontSize: 11,
        fontWeight: '700',
        fill: b.isPlayer ? '#22e6ff' : b.isZombie ? '#86efac' : b.team === 'blue' ? '#93c5fd' : '#fda4af',
        stroke: { color: '#05080f', width: 3 },
      },
      anchor: { x: 0.5, y: 1 },
    });

    const ammoText = new Text({
      text: `${b.maxAmmo}/${b.maxAmmo}`,
      style: {
        fontFamily: 'Orbitron, Rajdhani, sans-serif',
        fontSize: 9,
        fontWeight: '700',
        fill: '#fde047',
        stroke: { color: '#05080f', width: 2.5 },
      },
      anchor: { x: 0, y: 0.5 },
    });

    const coreText = new Text({
      text: '',
      style: {
        fontFamily: 'Orbitron, Rajdhani, sans-serif',
        fontSize: 10,
        fontWeight: '800',
        fill: '#22e6ff',
        stroke: { color: '#05080f', width: 3 },
      },
      anchor: { x: 0.5, y: 1 },
    });

    const telegraphGfx = new Graphics();
    const telegraphText = new Text({
      text: '',
      style: {
        fontFamily: 'Orbitron, Rajdhani, sans-serif',
        fontSize: 9,
        fontWeight: '800',
        fill: '#ff7ee2',
        stroke: { color: '#05080f', width: 3 },
      },
      anchor: { x: 0.5, y: 1 },
    });

    overheadContainer.addChild(hudGfx, nameText, ammoText, coreText, telegraphGfx, telegraphText);
    this.overheadContainer.addChild(overheadContainer);

    const targetTelegraphGfx = new Graphics();
    targetTelegraphGfx.blendMode = 'add';
    this.groundFxContainer.addChild(targetTelegraphGfx);

    return {
      id: b.id,
      classId: b.classId,
      facingSign: 1,
      walkDistance: 0,
      dustCooldown: 0,
      wasAttacking: false,
      attackSwingParity: 1,
      hoverPhase: (b.id.charCodeAt(0) || 1) * 0.9,
      burnEmitTimer: 0,
      poisonEmitTimer: 0,
      regenEmitTimer: 0,
      afterimageTimer: 0,
      displayHpPct: 1,
      lastName: b.name,
      lastAmmoLabel: '',
      lastCoreLabel: '',
      lastTelegraphLabel: '',
      shadowSprite,
      groundGfx,
      bodyContainer,
      sprite,
      flashSprite,
      auraGfx,
      overheadContainer,
      hudGfx,
      nameText,
      ammoText,
      coreText,
      telegraphGfx,
      telegraphText,
      targetTelegraphGfx,
      impactT: 0,
      impactMag: 0,
      impactFrameT: 0,
      leanT: 0,
      leanDir: 0,
      wasFlashing: false,
    };
  }

  private drawGroundRing(
    g: Graphics,
    b: BrawlerState,
    rx: number,
    ry: number,
    alpha: number,
    elapsed: number,
    scaleMult: number,
    mode: GameMode,
    isAirborne: boolean,
    bossEnraged: boolean
  ): void {
    g.clear();
    const isBoss = b.isZombie && b.zombieArchetype === 'boss';
    const teamColor = isBoss
      ? BOSS_RING_HEX
      : b.isZombie
        ? ZOMBIE_RING_HEX
        : b.team === 'blue'
          ? TEAM_BLUE_HEX
          : TEAM_RED_HEX;
    const classColor = parseHex(CLASSES[b.classId].colorHex);
    const ringAlpha = (isAirborne ? 0.45 : 1) * alpha;
    const rxBase = 22 * scaleMult;
    const ryBase = 10 * scaleMult;

    if (b.isZombie) {
      // Jagged corrupted glitch polygon ring for Cyber-Zombies
      const segs = isBoss ? 12 : 8;
      const jitterFreq = isBoss && bossEnraged ? 18 : 9;
      for (let k = 0; k < segs; k++) {
        const a0 = elapsed * (isBoss ? 1.5 : 0.9) + (k * Math.PI * 2) / segs;
        const a1 = a0 + (Math.PI * 2) / (segs * 1.45);
        const jit = 1 + 0.08 * Math.sin(elapsed * jitterFreq + k * 2.1);
        g.moveTo(rx + Math.cos(a0) * rxBase * jit, ry + 1 + Math.sin(a0) * ryBase * jit)
          .lineTo(rx + Math.cos(a1) * rxBase, ry + 1 + Math.sin(a1) * ryBase);
      }
      g.stroke({
        color: isBoss && bossEnraged ? 0xff2b4a : teamColor,
        width: isBoss ? 3.0 : 2.1,
        alpha: (isBoss ? 0.95 : 0.8) * ringAlpha,
        cap: 'round',
      });
    } else {
      // Crisp team neon ring
      g.ellipse(rx, ry + 1, rxBase, ryBase).stroke({
        color: teamColor,
        width: b.isPlayer ? 2.8 : 1.9,
        alpha: (b.isPlayer ? 0.95 : 0.74) * ringAlpha,
      });
    }

    // Directional aim chevron orbiting ground ring
    if (!isAirborne) {
      const a = b.aimAngle;
      const tipX = rx + Math.cos(a) * (rxBase + (b.isPlayer ? 11 : 8));
      const tipY = ry + 1 + Math.sin(a) * (ryBase + (b.isPlayer ? 6 : 4.5));
      const leftX = rx + Math.cos(a - 0.3) * (rxBase + 1);
      const leftY = ry + 1 + Math.sin(a - 0.3) * (ryBase + 0.8);
      const rightX = rx + Math.cos(a + 0.3) * (rxBase + 1);
      const rightY = ry + 1 + Math.sin(a + 0.3) * (ryBase + 0.8);
      g.poly([tipX, tipY, leftX, leftY, rightX, rightY]).fill({
        color: b.isPlayer ? 0xfef08a : teamColor,
        alpha: (b.isPlayer ? 0.96 : 0.72) * ringAlpha,
      });
    }

    // Unmistakable Golden-Cyan Hero Anchor for the human player
    if (b.isPlayer) {
      const rot = elapsed * 1.1;
      for (let k = 0; k < 2; k++) {
        const a0 = rot + k * Math.PI - 0.55;
        const a1 = a0 + 1.1;
        const segs = 6;
        for (let s = 0; s < segs; s++) {
          const t0 = a0 + ((a1 - a0) * s) / segs;
          const t1 = a0 + ((a1 - a0) * (s + 1)) / segs;
          g.moveTo(rx + Math.cos(t0) * (rxBase + 5), ry + 1 + Math.sin(t0) * (ryBase + 2.6))
            .lineTo(rx + Math.cos(t1) * (rxBase + 5), ry + 1 + Math.sin(t1) * (ryBase + 2.6));
        }
      }
      g.stroke({ color: 0xfacc15, width: 2.0, alpha: 0.88 * ringAlpha, cap: 'round' });
      g.ellipse(rx, ry + 1, rxBase + 2.5, ryBase + 1.3).stroke({
        color: 0xffffff,
        width: 1.0,
        alpha: 0.45 * ringAlpha,
      });
    }

    // Boss pulsing double crimson-gold hazard ring
    if (isBoss) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (bossEnraged ? 12 : 7));
      g.ellipse(rx, ry + 1, rxBase + 8 + pulse * 5, ryBase + 4 + pulse * 2.5).stroke({
        color: bossEnraged ? 0xff3b5c : 0xfef08a,
        width: bossEnraged ? 2.8 : 2.2,
        alpha: (0.5 + pulse * 0.45) * ringAlpha,
      });
    }

    // 4+ Core Carrier golden beacon ground ring in Core Grab
    if (mode === 'core_grab' && b.coresHeld >= 4) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 8);
      g.ellipse(rx, ry + 1, rxBase + 8 + pulse * 4, ryBase + 4 + pulse * 2).stroke({
        color: 0xfacc15,
        width: 2.4,
        alpha: (0.55 + pulse * 0.4) * ringAlpha,
      });
    }

    // Super-ready golden pulsing aura
    if (b.superCharge >= 1 && !b.isZombie) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
      g.ellipse(rx, ry + 1, rxBase + 5 + pulse * 3, ryBase + 2.5 + pulse * 1.5).stroke({
        color: 0xfbbf24,
        width: 1.8,
        alpha: (0.45 + pulse * 0.4) * ringAlpha,
      });
    }

    // Overcharge electric gold-cyan ground ring
    if (b.overchargeTimer > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 12);
      g.ellipse(rx, ry + 1, rxBase + 9 + pulse * 3, ryBase + 4.5 + pulse * 1.5).stroke({
        color: 0xfacc15,
        width: 2.2,
        alpha: (0.65 + pulse * 0.3) * ringAlpha,
      });
    }

    // Speed buff ring
    if (b.speedBuffTimer > 0) {
      g.ellipse(rx, ry + 1, rxBase + 7, ryBase + 3.5).stroke({
        color: classColor,
        width: 1.5,
        alpha: 0.65 * ringAlpha,
      });
    }

    // Spawn Protection ground ring
    const spawnShield = Math.max(b.spawnProtectTimer, b.spawnShieldTimer);
    if (spawnShield > 0) {
      const rapid = spawnShield <= 0.8;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (rapid ? 24 : 6));
      g.ellipse(rx, ry + 1, rxBase + 9, ryBase + 4.5).stroke({
        color: 0xe0f2fe,
        width: 2,
        alpha: (rapid ? 0.35 + pulse * 0.55 : 0.68 + pulse * 0.2) * ringAlpha,
      });
    }
  }

  private drawBodyAuras(
    g: Graphics,
    b: BrawlerState,
    elapsed: number,
    alpha: number,
    attackAngle: number,
    atkNorm: number,
    superNorm: number,
    isMelee: boolean,
    swingParity: 1 | -1,
    hoverPhase: number,
    airHeightPx: number,
    scaleMult: number,
    mode: GameMode,
    bossEnraged: boolean
  ): void {
    g.clear();
    const classDef = CLASSES[b.classId];
    const classColor = parseHex(classDef.colorHex);
    const accentColor = parseHex(classDef.accentHex);
    const cy = -28 * scaleMult - airHeightPx;

    // 4+ Core Carrier vertical golden holographic beacon in Core Grab
    if (mode === 'core_grab' && b.coresHeld >= 4) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 7);
      g.rect(-10, cy - 110, 20, 128).fill({ color: 0xfacc15, alpha: (0.09 + pulse * 0.06) * alpha });
      g.rect(-4, cy - 120, 8, 136).fill({ color: 0xfef08a, alpha: (0.14 + pulse * 0.08) * alpha });
    }

    // Stylistic Cyber-Zombie corrupted armor cracks, glitch scanbars, glowing visors & Boss Crown
    if (b.isZombie) {
      const isBoss = b.zombieArchetype === 'boss';
      const isBrute = b.zombieArchetype === 'brute';
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (isBoss ? 12 : 7) + hoverPhase);
      const zCol = isBoss ? (bossEnraged ? 0xff2b4a : 0xef4444) : isBrute ? 0xc084fc : 0x22c55e;
      const r = (isBoss ? 44 : 25) * scaleMult;

      // Cracked infection energy veins / outer aura
      g.circle(0, cy, r + pulse * 4)
        .stroke({ color: zCol, width: isBoss ? 3.0 : 1.7, alpha: (0.42 + pulse * 0.3) * alpha });

      // Jagged corruption lightning arcs on Brutes & Bosses
      if (isBoss || isBrute) {
        const arcs = isBoss ? (bossEnraged ? 5 : 3) : 2;
        for (let k = 0; k < arcs; k++) {
          const a = elapsed * (bossEnraged ? 6 : 3.5) + (k * Math.PI * 2) / arcs + hoverPhase;
          const x1 = Math.cos(a) * (r * 0.72);
          const y1 = cy + Math.sin(a) * (r * 0.72);
          const xm = Math.cos(a + 0.25) * (r * 0.96);
          const ym = cy + Math.sin(a + 0.25) * (r * 0.96);
          const x2 = Math.cos(a + 0.45) * (r * 1.15);
          const y2 = cy + Math.sin(a + 0.45) * (r * 1.15);
          g.moveTo(x1, y1).lineTo(xm, ym).lineTo(x2, y2).stroke({
            color: isBoss && bossEnraged ? 0xfef08a : zCol,
            width: isBoss ? 2.2 : 1.6,
            alpha: 0.85 * alpha,
            cap: 'round',
          });
        }
      }

      // Digital glitch scanbar flicker across zombie silhouette
      if (Math.sin(elapsed * 29 + hoverPhase * 3) > 0.78) {
        const gy = cy + Math.sin(elapsed * 53 + hoverPhase) * (16 * scaleMult);
        g.rect(-16 * scaleMult, gy, 32 * scaleMult, 2.5).fill({ color: zCol, alpha: 0.68 * alpha });
      }

      // Glowing cyber-visor eye slashes
      const eyeY = -51 * scaleMult - airHeightPx;
      const eyeCol = isBoss ? 0xfef08a : isBrute ? 0xf43f5e : 0x4ade80;
      g.moveTo(-6 * scaleMult, eyeY - 1.5)
        .lineTo(-2 * scaleMult, eyeY + 0.5)
        .moveTo(6 * scaleMult, eyeY - 1.5)
        .lineTo(2 * scaleMult, eyeY + 0.5)
        .stroke({ color: eyeCol, width: isBoss ? 3.0 : 2.2, alpha: 0.96 * alpha, cap: 'round' });

      // Boss glowing horned Apex Crown above head
      if (isBoss) {
        const crownY = -74 * scaleMult - airHeightPx;
        const cCol = bossEnraged ? 0xff3b5c : 0xfacc15;
        g.poly([
          -14, crownY + 4,
          -16, crownY - 9,
          -6, crownY - 1,
          0, crownY - 13,
          6, crownY - 1,
          16, crownY - 9,
          14, crownY + 4,
        ]).fill({ color: cCol, alpha: 0.9 * alpha });
      }
    }

    // Overcharge electric aura arcs around body
    if (b.overchargeTimer > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 14);
      const r = 30 * scaleMult + pulse * 3;
      g.circle(0, cy, r)
        .fill({ color: 0xfacc15, alpha: 0.1 * alpha })
        .circle(0, cy, r)
        .stroke({ color: 0xfacc15, width: 2.2, alpha: (0.65 + pulse * 0.3) * alpha });
      for (let k = 0; k < 3; k++) {
        const a = elapsed * 5.5 + (k * Math.PI * 2) / 3;
        const x1 = Math.cos(a) * (r - 5);
        const y1 = cy + Math.sin(a) * (r - 5);
        const x2 = Math.cos(a + 0.35) * (r + 7);
        const y2 = cy + Math.sin(a + 0.35) * (r + 7);
        g.moveTo(x1, y1).lineTo(x2, y2).stroke({ color: 0x38bdf8, width: 2, alpha: 0.9 * alpha, cap: 'round' });
      }
    }

    // Subtle hovering bio-drone rhythm for Cyber-Medic
    if (b.classId === 'medic' && !b.isZombie) {
      const dx = 24 + Math.cos(elapsed * 2.4 + hoverPhase) * 4;
      const dy = -56 - airHeightPx + Math.sin(elapsed * 4.5 + hoverPhase) * 4;
      g.circle(dx, dy, 6.5)
        .fill({ color: 0x22f59a, alpha: 0.32 * alpha })
        .circle(dx, dy, 4.5)
        .stroke({ color: 0x86efac, width: 1.4, alpha: 0.85 * alpha });
    }

    // Directional muzzle / punch / cleave / slash flash on attack
    if (atkNorm > 0.02) {
      const flashAlpha = Math.sin(atkNorm * Math.PI) * alpha;
      if (b.classId === 'brawler') {
        const fistX = Math.cos(attackAngle) * 28;
        const fistY = cy + Math.sin(attackAngle) * 22;
        const shockR = 16 + (1 - atkNorm) * 18;
        strokeArc(g, 0, cy, 36, attackAngle - 0.72, attackAngle + 0.72, {
          color: 0xff7b29,
          width: 7 * atkNorm + 2,
          alpha: 0.9 * flashAlpha,
          cap: 'round',
        });
        g.circle(fistX, fistY, shockR * 0.52).fill({ color: 0xffd166, alpha: 0.45 * flashAlpha });
        for (let k = -1; k <= 1; k++) {
          const sa = attackAngle + k * 0.35 + swingParity * 0.1;
          g.moveTo(fistX + Math.cos(sa) * 6, fistY + Math.sin(sa) * 6)
            .lineTo(fistX + Math.cos(sa) * 22, fistY + Math.sin(sa) * 22)
            .stroke({ color: 0xfde047, width: 2.2, alpha: 0.95 * flashAlpha, cap: 'round' });
        }
      } else if (b.classId === 'mech') {
        const span = 1.8;
        strokeArc(g, 0, cy, 44 * scaleMult, attackAngle - span * 0.5, attackAngle + span * 0.5, {
          color: 0xfbbf24,
          width: 8 * atkNorm + 3,
          alpha: 0.88 * flashAlpha,
          cap: 'round',
        });
        strokeArc(g, 0, cy, 34 * scaleMult, attackAngle - span * 0.45, attackAngle + span * 0.45, {
          color: 0x38bdf8,
          width: 4,
          alpha: 0.85 * flashAlpha,
          cap: 'round',
        });
      } else if (b.classId === 'assassin') {
        const cx = Math.cos(attackAngle) * 24;
        const sy = cy + Math.sin(attackAngle) * 20;
        const r = 24;
        g.moveTo(cx - Math.cos(attackAngle + 0.75) * r, sy - Math.sin(attackAngle + 0.75) * r)
          .lineTo(cx + Math.cos(attackAngle + 0.75) * r, sy + Math.sin(attackAngle + 0.75) * r)
          .moveTo(cx - Math.cos(attackAngle - 0.75) * r, sy - Math.sin(attackAngle - 0.75) * r)
          .lineTo(cx + Math.cos(attackAngle - 0.75) * r, sy + Math.sin(attackAngle - 0.75) * r)
          .stroke({ color: 0xf472b6, width: 4.5 * atkNorm + 1.5, alpha: 0.95 * flashAlpha, cap: 'round' });
        g.circle(cx, sy, 7).fill({ color: 0x4ade80, alpha: 0.65 * flashAlpha });
      } else if (isMelee) {
        const span = 1.95;
        strokeArc(g, 0, cy, 40, attackAngle - span * 0.5, attackAngle + span * 0.5, {
          color: 0xff2ebd,
          width: 7 * atkNorm + 2,
          alpha: 0.9 * flashAlpha,
          cap: 'round',
        });
        strokeArc(g, 0, cy, 31, attackAngle - span * 0.42, attackAngle + span * 0.42, {
          color: 0x22e6ff,
          width: 3,
          alpha: 0.85 * flashAlpha,
          cap: 'round',
        });
      } else {
        const mx = Math.cos(attackAngle) * 26;
        const my = cy + Math.sin(attackAngle) * 20;
        const muzzleR = 11 * atkNorm + 4;
        g.circle(mx, my, muzzleR).fill({ color: classColor, alpha: 0.5 * flashAlpha });
        g.circle(mx, my, muzzleR * 0.52).fill({ color: 0xffffff, alpha: 0.96 * flashAlpha });
        const fx = mx + Math.cos(attackAngle) * (15 * atkNorm + 5);
        const fy = my + Math.sin(attackAngle) * (15 * atkNorm + 5);
        g.moveTo(mx, my)
          .lineTo(fx, fy)
          .stroke({ color: accentColor, width: 3.5, alpha: 0.92 * flashAlpha, cap: 'round' });
      }
    }

    // Super expansion / spin pop
    if (superNorm > 0.02) {
      const popFade = Math.sin(superNorm * Math.PI) * alpha;
      const ringR = 26 + (1 - superNorm) * 28;
      const spin = elapsed * 12;
      g.circle(0, cy, ringR)
        .fill({ color: classColor, alpha: 0.2 * popFade })
        .circle(0, cy, ringR)
        .stroke({ color: 0xfde047, width: 3, alpha: 0.92 * popFade });
      for (let k = 0; k < 4; k++) {
        const a = spin + (k * Math.PI) / 2;
        g.moveTo(Math.cos(a) * (ringR - 6), cy + Math.sin(a) * (ringR - 6))
          .lineTo(Math.cos(a) * (ringR + 9), cy + Math.sin(a) * (ringR + 9))
          .stroke({ color: accentColor, width: 2.4, alpha: 0.9 * popFade, cap: 'round' });
      }
    }

    // Burn flickering orange-amber flame aura
    if (b.burnTimer > 0) {
      const flicker = 0.5 + 0.5 * Math.sin(elapsed * 22);
      g.circle(0, cy, 25 + flicker * 3)
        .fill({ color: 0xff7b29, alpha: (0.14 + flicker * 0.1) * alpha })
        .circle(0, cy, 25 + flicker * 3)
        .stroke({ color: 0xfde047, width: 1.8, alpha: (0.45 + flicker * 0.3) * alpha });
    }

    // Poison toxic green/violet aura ring
    if (b.poisonTimer > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 10);
      g.circle(0, cy, 26 + pulse * 2.5)
        .fill({ color: 0x22c55e, alpha: (0.12 + pulse * 0.06) * alpha })
        .circle(0, cy, 26 + pulse * 2.5)
        .stroke({ color: 0x86efac, width: 1.6, alpha: (0.5 + pulse * 0.25) * alpha })
        .circle(0, cy, 21)
        .stroke({ color: 0xc084fc, width: 1.2, alpha: 0.45 * alpha });
    }

    // Out-of-combat emerald regeneration halo
    if (b.isRegenerating) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6.5);
      g.circle(0, cy, 28 + pulse * 3)
        .fill({ color: 0x22f59a, alpha: (0.12 + pulse * 0.08) * alpha })
        .circle(0, cy, 28 + pulse * 3)
        .stroke({ color: 0x22f59a, width: 1.8, alpha: (0.5 + pulse * 0.3) * alpha });
    }

    // Spawn Protection Bubble
    const spawnShield = Math.max(b.spawnProtectTimer, b.spawnShieldTimer);
    if (spawnShield > 0) {
      const rapid = spawnShield <= 0.8;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (rapid ? 24 : 5.5));
      const bubbleAlpha = (rapid ? 0.25 + pulse * 0.65 : 0.72 + pulse * 0.2) * alpha;
      const r = 35 + (rapid ? pulse * 2.5 : 0);
      g.circle(0, cy, r)
        .fill({ color: 0x22e6ff, alpha: 0.12 * bubbleAlpha })
        .circle(0, cy, r)
        .stroke({ color: 0xe0f2fe, width: 2.2, alpha: bubbleAlpha });

      const hexR = r * 0.84;
      const rot = elapsed * 0.8;
      for (let k = 0; k < 6; k++) {
        const a = rot + (k * Math.PI) / 3;
        this.hexPts[k * 2] = Math.cos(a) * hexR;
        this.hexPts[k * 2 + 1] = cy + Math.sin(a) * hexR;
      }
      g.poly(this.hexPts).stroke({ color: 0x22e6ff, width: 1.4, alpha: 0.65 * bubbleAlpha });
    }

    // Shield dome aura
    if (b.shieldTimer > 0 || b.shieldHp > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 7);
      g.circle(0, cy, 32 * scaleMult + pulse * 2)
        .fill({ color: 0x38bdf8, alpha: 0.14 * alpha })
        .circle(0, cy, 32 * scaleMult + pulse * 2)
        .stroke({ color: 0x7dd3fc, width: 2, alpha: (0.65 + pulse * 0.25) * alpha });
    }

    // ---- Gadget auras ----
    const gdef = GADGETS[b.gadgetId];

    if (b.gadgetId === 'mech_bulwark' && b.gadget.active) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 8);
      const facing = b.gadget.aimAngle;
      const halfArc = Math.PI / 3;
      const arcR = 34 + pulse * 2;
      const segs = 12;
      for (let k = 0; k <= segs; k++) {
        const a = facing - halfArc + (k / segs) * halfArc * 2;
        const px = Math.cos(a) * arcR;
        const py = cy + Math.sin(a) * arcR;
        if (k === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke({ color: 0x93c5fd, width: 4.5, alpha: (0.7 + pulse * 0.25) * alpha });
      g.circle(0, cy, arcR).stroke({ color: 0xbfdbfe, width: 1.2, alpha: 0.28 * alpha });
    }

    if (b.gadgetId === 'mech_damagebank' && b.gadget.active) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
      g.circle(0, cy, 30 + pulse * 3)
        .fill({ color: 0xa78bfa, alpha: 0.16 * alpha })
        .circle(0, cy, 30 + pulse * 3)
        .stroke({ color: 0xc4b5fd, width: 2, alpha: 0.6 * alpha });
    }

    if (b.gadgetId === 'hunter_scope' && b.gadget.active) {
      const rot = elapsed * 2.4;
      g.circle(0, cy, 36).stroke({ color: 0x38bdf8, width: 1.6, alpha: 0.55 * alpha });
      for (let k = 0; k < 4; k++) {
        const a = rot + (k * Math.PI) / 2;
        g.moveTo(Math.cos(a) * 30, cy + Math.sin(a) * 30)
          .lineTo(Math.cos(a) * 42, cy + Math.sin(a) * 42)
          .stroke({ color: 0xbae6fd, width: 2.2, alpha: 0.8 * alpha });
      }
    }

    if (
      b.gadget.active &&
      (b.gadgetId === 'assassin_dashfrenzy' ||
        b.gadgetId === 'assassin_poisonfrenzy' ||
        b.gadgetId === 'brawler_adrenaline' ||
        b.gadgetId === 'jester_luckydraw')
    ) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 9);
      const gc = parseHex(gdef.colorHex);
      g.circle(0, cy, 28 + pulse * 3).stroke({
        color: gc,
        width: 2.4,
        alpha: (0.5 + pulse * 0.35) * alpha,
      });
    }

    if (b.gadgetId === 'hunter_mines' && b.gadget.charges > 0) {
      for (let k = 0; k < b.gadget.charges; k++) {
        g.circle(-10 + k * 10, cy - 42, 3.4).fill({ color: 0xfb923c, alpha: 0.9 * alpha });
      }
    }

    // 3+ Kill-Streak crackling momentum aura on hot-streak brawlers
    if (!b.isZombie && b.killStreak >= 3) {
      const intensity = Math.min(1, 0.55 + (b.killStreak - 3) * 0.15);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 13 + hoverPhase);
      const streakR = 31 * scaleMult + pulse * 3;
      const streakCol = b.killStreak >= 5 ? 0xff3b5c : 0xff7b29;
      g.circle(0, cy, streakR).stroke({
        color: streakCol,
        width: 2.0,
        alpha: (0.45 + pulse * 0.35) * intensity * alpha,
      });
      for (let k = 0; k < 3; k++) {
        const a = elapsed * 6.5 + (k * Math.PI * 2) / 3 + hoverPhase;
        const x1 = Math.cos(a) * (streakR - 4);
        const y1 = cy + Math.sin(a) * (streakR - 4);
        const x2 = Math.cos(a + 0.28) * (streakR + 8);
        const y2 = cy + Math.sin(a + 0.28) * (streakR + 8);
        g.moveTo(x1, y1).lineTo(x2, y2).stroke({
          color: 0xfef08a,
          width: 1.8,
          alpha: 0.85 * intensity * alpha,
          cap: 'round',
        });
      }
    }

    // Orbital Horde Cyber-Augment pips (1–4 subtle glowing nodes orbiting the hero)
    if (b.hordeAugments && b.hordeAugments.length > 0) {
      const pipCount = Math.min(4, b.hordeAugments.length);
      const orbitR = 32 * scaleMult;
      for (let k = 0; k < pipCount; k++) {
        const augDef = HORDE_AUGMENTS[b.hordeAugments[k]];
        const pipColor = augDef ? parseHex(augDef.colorHex) : 0x22e6ff;
        const a = elapsed * 2.1 + (k * Math.PI * 2) / pipCount + hoverPhase;
        const px = Math.cos(a) * orbitR;
        const py = cy + Math.sin(a) * 11;
        g.circle(px, py, 4.8).fill({ color: pipColor, alpha: 0.42 * alpha });
        g.circle(px, py, 2.5).fill({ color: 0xffffff, alpha: 0.92 * alpha });
      }
    }

    // Stun spinning stars above head
    if (b.stunTimer > 0) {
      const rot = elapsed * 7;
      for (let s = 0; s < 3; s++) {
        const a = rot + (s * Math.PI * 2) / 3;
        const sx = Math.cos(a) * 16;
        const sy = cy - 40 + Math.sin(a) * 5;
        g.circle(sx, sy, 3.2).fill({ color: 0xfde047, alpha: 0.95 });
      }
    }
  }

  private drawOverheadHud(
    vis: BrawlerVisual,
    b: BrawlerState,
    rx: number,
    ry: number,
    spriteHeight: number,
    elapsed: number,
    dt: number,
    alpha: number,
    mode: GameMode
  ): void {
    const topY = ry - spriteHeight - 8;
    vis.overheadContainer.position.set(rx, topY);
    vis.overheadContainer.alpha = alpha;

    const g = vis.hudGfx;
    g.clear();

    const isBoss = b.isZombie && b.zombieArchetype === 'boss';
    const maxAmmo = Math.max(1, Math.round(b.maxAmmo || 3));
    const barW = isBoss ? 92 : maxAmmo > 3 ? 68 : 60;
    const barH = isBoss ? 10 : 8;
    const x0 = -barW / 2;

    const hpPct = clamp(b.hp / Math.max(1, b.maxHp), 0, 1);
    // Smooth trailing white damage-drain bar
    if (hpPct < vis.displayHpPct) {
      vis.displayHpPct = Math.max(hpPct, vis.displayHpPct - dt * 1.65);
    } else {
      vis.displayHpPct = hpPct;
    }

    const isAlly = b.isPlayer || b.team === 'blue';
    const hpColor = b.isPlayer
      ? 0x22f59a
      : isBoss
        ? 0xef4444
        : b.isZombie
          ? 0x4ade80
          : isAlly
            ? 0x38bdf8
            : 0xff3b5c;

    // HP Bar dark comic-ink frame & fill
    g.roundRect(x0 - 1.5, -1.5, barW + 3, barH + 3, 3.5).fill({ color: 0x05080f, alpha: 0.94 });
    g.roundRect(x0, 0, barW, barH, 2.5).fill({ color: 0x162133, alpha: 0.95 });

    // Trailing damage drain chunk
    if (vis.displayHpPct > hpPct + 0.01) {
      g.roundRect(x0, 0, Math.max(3, barW * vis.displayHpPct), barH, 2.5).fill({
        color: 0xffffff,
        alpha: 0.78,
      });
    }

    if (hpPct > 0) {
      const fillW = Math.max(3, barW * hpPct);
      g.roundRect(x0, 0, fillW, barH, 2.5).fill({ color: hpColor, alpha: 1 });
      g.roundRect(x0 + 1, 1, Math.max(1, fillW - 2), 2.5, 1).fill({
        color: 0xffffff,
        alpha: 0.3,
      });
    }

    // Shield HP overlay strip on top of HP bar
    if (b.shieldHp > 0) {
      const shieldPct = Math.min(1, b.shieldHp / Math.max(1, b.maxHp));
      g.roundRect(x0, 0, barW * shieldPct, 3.2, 1.5).fill({ color: 0x7dd3fc, alpha: 0.94 });
    }

    // Player ammo segments + slim Super charge bar
    const ammoY = barH + 3;
    if (b.isPlayer) {
      const segGap = maxAmmo >= 5 ? 1.8 : 2.5;
      const segW = (barW - segGap * (maxAmmo - 1)) / maxAmmo;
      const segH = 5;
      const fullSlots = Math.floor(b.ammo + 0.0001);
      const frac = clamp(b.ammo - fullSlots, 0, 1);

      for (let s = 0; s < maxAmmo; s++) {
        const sx = x0 + s * (segW + segGap);
        g.roundRect(sx - 1, ammoY - 1, segW + 2, segH + 2, 2).fill({ color: 0x05080f, alpha: 0.9 });
        g.roundRect(sx, ammoY, segW, segH, 1.5).fill({ color: 0x1a2436, alpha: 0.95 });

        if (s < fullSlots) {
          g.roundRect(sx, ammoY, segW, segH, 1.5).fill({
            color: b.overchargeTimer > 0 ? 0x38bdf8 : 0xfacc15,
            alpha: 1,
          });
        } else if (s === fullSlots && frac > 0.02) {
          g.roundRect(sx, ammoY, segW * frac, segH, 1.5).fill({ color: 0xf59e0b, alpha: 0.65 });
        }
      }

      // Slim Super charge bar directly under ammo
      const superY = ammoY + segH + 2.5;
      const superPct = clamp(b.superCharge, 0, 1);
      const superReady = superPct >= 1;
      const superPulse = superReady ? 0.72 + 0.28 * Math.sin(elapsed * 10) : 0.9;
      g.roundRect(x0 - 0.5, superY - 0.5, barW + 1, 3.5, 1.5).fill({ color: 0x05080f, alpha: 0.85 });
      if (superPct > 0.01) {
        g.roundRect(x0, superY, Math.max(2, barW * superPct), 2.5, 1.2).fill({
          color: superReady ? 0xfef08a : 0xc084fc,
          alpha: superPulse,
        });
      }

      vis.ammoText.visible = true;
      const ammoStr = `${Math.min(maxAmmo, fullSlots)}/${maxAmmo}`;
      if (vis.lastAmmoLabel !== ammoStr) {
        vis.lastAmmoLabel = ammoStr;
        vis.ammoText.text = ammoStr;
      }
      vis.ammoText.position.set(x0 + barW + 4, ammoY + segH * 0.5);
    } else {
      vis.ammoText.visible = false;
    }

    // Dirty-checked Name label (avoid redundant CanvasText re-rasterization!)
    const displayName = b.overchargeTimer > 0 ? `⚡ ${b.name}` : b.name;
    if (vis.lastName !== displayName) {
      vis.lastName = displayName;
      vis.nameText.text = displayName;
    }
    vis.nameText.position.set(0, -4);

    // Mode-specific floating badge above name: Bounty ★ N OR Core Grab ◆ N
    let badgeText = '';
    let badgeColor = '#22e6ff';
    if (mode === 'bounty' && !b.isZombie) {
      const val = Math.max(1, Math.round(b.bountyValue || 2));
      badgeText = `★ ${val}`;
      badgeColor = val >= 5 ? '#fde047' : '#fbbf24';
    } else if (mode === 'core_grab' && b.coresHeld > 0) {
      badgeText = `◆ ${b.coresHeld}`;
      badgeColor = b.coresHeld >= 4 ? '#fde047' : '#22e6ff';
    } else if (isBoss) {
      badgeText = '☠ APEX BOSS';
      badgeColor = '#ff5c7c';
    }

    if (badgeText) {
      vis.coreText.visible = true;
      if (vis.lastCoreLabel !== badgeText) {
        vis.lastCoreLabel = badgeText;
        vis.coreText.text = badgeText;
        vis.coreText.style.fill = badgeColor;
      }
      vis.coreText.position.set(0, -17);
    } else {
      vis.coreText.visible = false;
    }

    // Jester Random Cyber-Box telegraphed icon above head & ground target
    this.drawJesterTelegraph(vis, b, elapsed, Boolean(badgeText));
  }

  private drawJesterTelegraph(
    vis: BrawlerVisual,
    b: BrawlerState,
    elapsed: number,
    hasUpperBadge: boolean
  ): void {
    const box = b.jesterBoxState;
    const active = Boolean((box && box.active) || b.jesterBoxTelegraph);
    vis.telegraphGfx.clear();

    if (!active) {
      vis.telegraphText.visible = false;
      vis.targetTelegraphGfx.visible = false;
      return;
    }

    const outcome = box?.outcome ?? null;
    const label =
      (box?.telegraph && box.telegraph.trim()) ||
      b.jesterBoxTelegraph ||
      this.outcomeLabel(outcome);

    const headOffsetY = hasUpperBadge ? -38 : -26;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 14);
    const badgeColor = this.outcomeColor(outcome);

    vis.telegraphGfx
      .roundRect(-24, headOffsetY - 18, 48, 18, 5)
      .fill({ color: 0x0b1020, alpha: 0.92 })
      .stroke({ color: badgeColor, width: 1.8, alpha: 0.85 + pulse * 0.15 });

    this.drawOutcomeSymbol(vis.telegraphGfx, -14, headOffsetY - 9, outcome, badgeColor);

    vis.telegraphText.visible = true;
    const upperLabel = label.toUpperCase().slice(0, 8);
    if (vis.lastTelegraphLabel !== upperLabel) {
      vis.lastTelegraphLabel = upperLabel;
      vis.telegraphText.text = upperLabel;
      vis.telegraphText.style.fill = `#${badgeColor.toString(16).padStart(6, '0')}`;
    }
    vis.telegraphText.position.set(6, headOffsetY - 2);

    if (box && box.active && (box.x !== 0 || box.y !== 0)) {
      vis.targetTelegraphGfx.visible = true;
      const tg = vis.targetTelegraphGfx;
      tg.clear();
      const radius = TILE_SIZE * 2.5;
      tg.circle(box.x, box.y, radius)
        .fill({ color: badgeColor, alpha: 0.08 + pulse * 0.07 })
        .circle(box.x, box.y, radius)
        .stroke({ color: badgeColor, width: 2.2, alpha: 0.65 + pulse * 0.3 });
      const r = 12 + pulse * 3;
      tg.poly([box.x, box.y - r, box.x + r, box.y, box.x, box.y + r, box.x - r, box.y]).stroke({
        color: 0x22e6ff,
        width: 2,
        alpha: 0.9,
      });
    }
  }

  private drawOutcomeSymbol(
    g: Graphics,
    cx: number,
    cy: number,
    outcome: JesterBoxOutcome | null,
    color: number
  ): void {
    switch (outcome) {
      case 'smoke_invis':
        g.circle(cx - 2, cy + 1, 3.5)
          .circle(cx + 2, cy, 4)
          .fill({ color, alpha: 0.95 });
        break;
      case 'stun_pulse':
        g.poly([cx + 1, cy - 5, cx - 3, cy, cx, cy, cx - 1, cy + 5, cx + 3, cy, cx, cy]).fill({
          color,
          alpha: 0.95,
        });
        break;
      case 'speed_heal':
        g.rect(cx - 1.5, cy - 4.5, 3, 9)
          .rect(cx - 4.5, cy - 1.5, 9, 3)
          .fill({ color, alpha: 0.95 });
        break;
      case 'plasma_blast':
      default:
        g.poly([
          cx, cy - 5,
          cx + 1.8, cy - 1.8,
          cx + 5, cy,
          cx + 1.8, cy + 1.8,
          cx, cy + 5,
          cx - 1.8, cy + 1.8,
          cx - 5, cy,
          cx - 1.8, cy - 1.8,
        ]).fill({ color, alpha: 0.95 });
        break;
    }
  }

  private outcomeLabel(outcome: JesterBoxOutcome | null): string {
    switch (outcome) {
      case 'smoke_invis':
        return 'SMOKE';
      case 'stun_pulse':
        return 'STUN';
      case 'speed_heal':
        return 'BOOST';
      case 'plasma_blast':
        return 'BLAST';
      default:
        return 'BOX?';
    }
  }

  private outcomeColor(outcome: JesterBoxOutcome | null): number {
    switch (outcome) {
      case 'smoke_invis':
        return 0x94a3b8;
      case 'stun_pulse':
        return 0xfbbf24;
      case 'speed_heal':
        return 0x22f59a;
      case 'plasma_blast':
        return 0xff2ebd;
      default:
        return 0xff2ebd;
    }
  }

  public destroy(): void {
    for (let i = 0; i < this.afterimagePool.length; i++) {
      this.afterimagePool[i].sprite.destroy();
    }
    this.afterimagePool.length = 0;
    for (const vis of this.visuals.values()) {
      vis.shadowSprite.destroy();
      vis.groundGfx.destroy();
      vis.bodyContainer.destroy({ children: true });
      vis.overheadContainer.destroy({ children: true });
      vis.targetTelegraphGfx.destroy();
    }
    this.visuals.clear();
  }
}
