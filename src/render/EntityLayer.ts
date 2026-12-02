import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { CLASSES } from '../data/classes';
import { GADGETS } from '../data/gadgets';
import { TILE_SIZE } from '../data/maps';
import type { BrawlerState, ClassId, JesterBoxOutcome, TeamId } from '../types';

export type SpriteTextureMap = Partial<Record<ClassId, Texture>>;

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
  groundGfx: Graphics;
  bodyContainer: Container;
  sprite: Sprite;
  auraGfx: Graphics;
  overheadContainer: Container;
  hudGfx: Graphics;
  nameText: Text;
  ammoText: Text;
  coreText: Text;
  telegraphGfx: Graphics;
  telegraphText: Text;
  targetTelegraphGfx: Graphics;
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

type StatusMoteKind = 'burn' | 'poison' | 'regen';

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
const MAX_STEP_DUST = 56;
const MAX_STATUS_MOTES = 96;

const SPRITE_HEIGHT_BY_CLASS: Record<ClassId, number> = {
  brawler: 76,
  mech: 84,
  medic: 74,
  assassin: 74,
  hunter: 76,
  hazard: 76,
  jester: 75,
  glitcher: 76,
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHex(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

export class EntityLayer {
  public readonly groundFxContainer = new Container();
  public readonly overheadContainer = new Container();
  private readonly ySortContainer: Container;

  private readonly dustGfx = new Graphics();
  private readonly dustPool: StepDust[] = [];
  private dustCursor = 0;

  private readonly statusMoteGfx = new Graphics();
  private readonly statusMotePool: StatusMote[] = [];
  private statusMoteCursor = 0;
  private readonly activeIds = new Set<string>();
  private readonly hexPts: number[] = new Array(12).fill(0);

  private textures: SpriteTextureMap = {};
  private visuals = new Map<string, BrawlerVisual>();

  constructor(ySortContainer: Container) {
    this.ySortContainer = ySortContainer;
    this.groundFxContainer.label = 'EntityGroundFxLayer';
    this.overheadContainer.label = 'EntityOverheadLayer';

    this.groundFxContainer.addChild(this.dustGfx);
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
  }

  public setTextures(textures: SpriteTextureMap): void {
    this.textures = textures;
    for (const v of this.visuals.values()) {
      const tex = this.textures[v.classId];
      if (tex && v.sprite.texture !== tex) {
        v.sprite.texture = tex;
      }
    }
  }

  private spawnStepDust(x: number, y: number, vx: number, vy: number, classId: ClassId): void {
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
    m.y = y - 10 - Math.random() * 26;
    m.vx = (Math.random() - 0.5) * 18;
    m.vy = kind === 'burn' ? -46 - Math.random() * 24 : kind === 'poison' ? -30 - Math.random() * 18 : -36 - Math.random() * 16;
    m.elapsed = 0;
    m.duration = kind === 'burn' ? 0.38 : 0.48;
    m.size = kind === 'burn' ? 2.6 + Math.random() * 1.4 : kind === 'poison' ? 2.8 + Math.random() * 1.2 : 3.2;
    m.color =
      kind === 'burn'
        ? Math.random() > 0.35
          ? 0xff7b29
          : 0xfde047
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
      const alpha = (1 - t) * 0.9;
      if (m.kind === 'regen') {
        const s = m.size * (1 - t * 0.35);
        g.rect(m.x - s * 0.35, m.y - s, s * 0.7, s * 2)
          .rect(m.x - s, m.y - s * 0.35, s * 2, s * 0.7)
          .fill({ color: m.color, alpha });
      } else if (m.kind === 'burn') {
        const r = m.size * (1 - t * 0.5);
        g.circle(m.x, m.y, r).fill({ color: m.color, alpha });
      } else {
        const r = m.size * (0.85 - t * 0.4);
        g.ellipse(m.x, m.y, r * 0.85, r * 1.25).fill({ color: m.color, alpha });
      }
    }
  }

  public update(
    brawlers: BrawlerState[],
    alpha: number,
    viewerTeam: TeamId,
    elapsed: number,
    dt = 1 / 60
  ): void {
    this.activeIds.clear();
    this.updateStepDust(dt);
    this.updateStatusMotes(dt);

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
        vis.sprite.texture = this.textures[b.classId] ?? Texture.EMPTY;
      } else if (this.textures[b.classId] && vis.sprite.texture !== this.textures[b.classId]) {
        vis.sprite.texture = this.textures[b.classId]!;
      }

      const hiddenEnemy = b.team !== viewerTeam && !b.visibleToEnemy;
      const shouldShow = b.alive && !hiddenEnemy;

      vis.groundGfx.visible = shouldShow;
      vis.bodyContainer.visible = shouldShow;
      vis.overheadContainer.visible = shouldShow;
      vis.targetTelegraphGfx.visible = false;

      if (!shouldShow) {
        continue;
      }

      // Snap if respawned / teleported a huge distance (> 5 tiles)
      const jumpDistSq = (b.x - b.prevX) ** 2 + (b.y - b.prevY) ** 2;
      const useLerp = jumpDistSq < (TILE_SIZE * 5) ** 2;
      const rx = useLerp ? lerp(b.prevX, b.x, alpha) : b.x;
      const ry = useLerp ? lerp(b.prevY, b.y, alpha) : b.y;

      const isStealthed = b.inBush || b.invisTimer > 0;
      const entityAlpha = isStealthed ? 0.52 : 1.0;

      // Facing direction with hysteresis to avoid flipping on vertical aim
      const attackAngle = b.attackAnimAngle ?? b.aimAngle;
      const activeFacingAngle = b.attackAnimTimer && b.attackAnimTimer > 0 ? attackAngle : b.aimAngle;
      const cosAim = Math.cos(activeFacingAngle);
      if (cosAim < -0.18) vis.facingSign = -1;
      else if (cosAim > 0.18) vis.facingSign = 1;

      // Personalized walk gait per class (zero allocation)
      const speedSq = b.vx * b.vx + b.vy * b.vy;
      const isMoving = speedSq > 140;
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

      let walkOffsetX = 0;
      let walkBounce = Math.sin(elapsed * 2.8) * 0.9;
      let walkTilt = 0;
      let walkSkewX = 0;
      let strideSquashX = 1;
      let strideSquashY = 1;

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
            walkTilt = Math.cos(moveAngle) * 0.035;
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
            walkTilt = Math.cos(moveAngle) * 0.065;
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
            walkTilt = Math.cos(moveAngle) * 0.04;
            break;
          }
        }
      } else if (b.classId === 'glitcher') {
        walkBounce = 4.2 + Math.sin(elapsed * 3.8 + vis.hoverPhase) * 2.2;
      }

      // Track attack swing edge to alternate left/right punch & slash parity
      const atkTimer = b.attackAnimTimer ?? 0;
      const isAttacking = atkTimer > 0.005;
      if (isAttacking && !vis.wasAttacking) {
        vis.attackSwingParity = vis.attackSwingParity === 1 ? -1 : 1;
      }
      vis.wasAttacking = isAttacking;

      // Shoot / Punch / Cleave / Slash directional lunge, twist & recoil
      const atkDur = Math.max(0.24, Math.min(0.45, CLASSES[b.classId].attackCooldownSec * 0.85));
      const atkNorm = atkTimer > 0 ? Math.max(0, Math.min(1, atkTimer / atkDur)) : 0;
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
          lungeMag = 14 * atkWave;
          attackStretchX = 1 + 0.16 * atkWave;
          attackStretchY = 1 - 0.08 * atkWave;
          attackTilt = vis.attackSwingParity * 0.22 * atkWave;
          attackSkewX = vis.attackSwingParity * 0.12 * atkWave;
        } else if (b.classId === 'mech') {
          // Wind-up pullback into heavy hammer cleave swing
          const sweep = atkNorm > 0.65 ? -(atkNorm - 0.65) * 2.2 : (0.65 - atkNorm) * 1.54;
          lungeMag = sweep * 11;
          attackTilt = (sweep > 0 ? 0.28 : -0.18) * (vis.facingSign || 1);
          attackStretchX = 1 + 0.14 * Math.max(0, sweep);
          attackStretchY = 1 - 0.08 * Math.max(0, sweep);
        } else if (b.classId === 'assassin') {
          lungeMag = 11 * atkWave;
          attackTilt = vis.attackSwingParity * 0.22 * atkWave;
          attackSkewX = vis.attackSwingParity * 0.14 * atkWave;
          attackStretchX = 1 + 0.15 * atkWave;
          attackStretchY = 1 - 0.08 * atkWave;
        } else if (isJesterSlash) {
          lungeMag = 12 * atkWave;
          attackTilt = Math.sin(atkNorm * Math.PI * 1.35) * 0.36 * vis.attackSwingParity;
          attackStretchX = 1 + 0.16 * atkWave;
          attackStretchY = 1 - 0.06 * atkWave;
        } else {
          lungeMag = -7 * atkWave;
          attackStretchX = 1 - 0.09 * atkWave;
          attackStretchY = 1 + 0.11 * atkWave;
          attackTilt = Math.cos(attackAngle) * -0.11 * atkWave;
        }
      }

      const lungeX = Math.cos(attackAngle) * lungeMag;
      const lungeY = Math.sin(attackAngle) * lungeMag;

      // Super cast expansion / spin pop
      const superTimer = b.superAnimTimer ?? 0;
      const superNorm = superTimer > 0 ? Math.max(0, Math.min(1, superTimer / 0.45)) : 0;
      const superPop = superTimer > 0 ? 1 + Math.sin(superNorm * Math.PI) * 0.22 : 1;
      const superSpinTilt =
        superTimer > 0 && (b.classId === 'brawler' || b.classId === 'mech')
          ? Math.sin(superNorm * Math.PI * 3) * 0.22
          : 0;

      const baseSize = SPRITE_HEIGHT_BY_CLASS[b.classId] ?? 76;
      const texW = Math.max(1, vis.sprite.texture.width || 128);
      const texH = Math.max(1, vis.sprite.texture.height || 128);
      const uniformScaleX = (baseSize / texW) * strideSquashX * attackStretchX * superPop;
      const uniformScaleY = (baseSize / texH) * strideSquashY * attackStretchY * superPop;

      vis.sprite.scale.set(uniformScaleX * vis.facingSign, uniformScaleY);
      vis.sprite.skew.set(walkSkewX + attackSkewX, 0);
      vis.sprite.rotation = walkTilt + attackTilt + superSpinTilt;
      vis.sprite.position.set(walkOffsetX + lungeX, -walkBounce + lungeY);
      vis.sprite.alpha = entityAlpha;

      // Status tint composition: hitFlash > stun > burn > poison > super > normal
      if (b.hitFlashTimer && b.hitFlashTimer > 0) {
        vis.sprite.tint = 0xff9eb5;
      } else if (b.stunTimer > 0) {
        vis.sprite.tint = 0xfef08a;
      } else if (b.burnTimer > 0) {
        vis.sprite.tint = Math.sin(elapsed * 26) > 0 ? 0xff9d5c : 0xffbe7b;
      } else if (b.poisonTimer > 0) {
        vis.sprite.tint = 0x86efac;
      } else if (superTimer > 0) {
        vis.sprite.tint = 0xe0f2fe;
      } else {
        vis.sprite.tint = 0xffffff;
      }

      // Emit Burn / Poison / Regen status motes (zero allocation)
      if (b.burnTimer > 0) {
        vis.burnEmitTimer -= dt;
        if (vis.burnEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry, 'burn');
          vis.burnEmitTimer = 0.08;
        }
      } else {
        vis.burnEmitTimer = 0;
      }

      if (b.poisonTimer > 0) {
        vis.poisonEmitTimer -= dt;
        if (vis.poisonEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry, 'poison');
          vis.poisonEmitTimer = 0.1;
        }
      } else {
        vis.poisonEmitTimer = 0;
      }

      if (b.isRegenerating) {
        vis.regenEmitTimer -= dt;
        if (vis.regenEmitTimer <= 0) {
          this.spawnStatusMote(rx, ry, 'regen');
          vis.regenEmitTimer = 0.12;
        }
      } else {
        vis.regenEmitTimer = 0;
      }

      // Position Y-sorted body container
      vis.bodyContainer.position.set(rx, ry);
      vis.bodyContainer.zIndex = ry;

      // Ground contact shadow + team neon ring
      this.drawGroundRing(vis.groundGfx, b, rx, ry, entityAlpha, elapsed);

      // Shield / Stun / Attack Muzzle Flash / Super Pop auras around body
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
        vis.hoverPhase
      );

      // Overhead HP bar + variable maxAmmo segments + core badge + Jester Cyber-Box telegraph
      this.drawOverheadHud(vis, b, rx, ry, baseSize, elapsed, entityAlpha);
    }

    // Remove departed entities
    for (const [id, vis] of this.visuals.entries()) {
      if (!this.activeIds.has(id)) {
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
  }

  private createBrawlerVisual(b: BrawlerState): BrawlerVisual {
    const groundGfx = new Graphics();
    this.groundFxContainer.addChild(groundGfx);

    const bodyContainer = new Container();
    const sprite = new Sprite(this.textures[b.classId] ?? Texture.EMPTY);
    sprite.anchor.set(0.5, 0.93);
    const baseSize = SPRITE_HEIGHT_BY_CLASS[b.classId] ?? 76;
    sprite.width = baseSize;
    sprite.height = baseSize;

    const auraGfx = new Graphics();
    auraGfx.blendMode = 'add';

    bodyContainer.addChild(sprite, auraGfx);
    this.ySortContainer.addChild(bodyContainer);

    const overheadContainer = new Container();
    const hudGfx = new Graphics();
    const nameText = new Text({
      text: b.name,
      style: {
        fontFamily: 'Rajdhani, sans-serif',
        fontSize: 11,
        fontWeight: '700',
        fill: b.isPlayer ? '#22e6ff' : b.team === 'blue' ? '#93c5fd' : '#fda4af',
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
      groundGfx,
      bodyContainer,
      sprite,
      auraGfx,
      overheadContainer,
      hudGfx,
      nameText,
      ammoText,
      coreText,
      telegraphGfx,
      telegraphText,
      targetTelegraphGfx,
    };
  }

  private drawGroundRing(
    g: Graphics,
    b: BrawlerState,
    rx: number,
    ry: number,
    alpha: number,
    elapsed: number
  ): void {
    g.clear();
    const teamColor = b.team === 'blue' ? TEAM_BLUE_HEX : TEAM_RED_HEX;
    const classColor = parseHex(CLASSES[b.classId].colorHex);

    // Subtle dark ellipse contact shadow underneath feet
    g.ellipse(rx, ry + 2, 19, 8.5).fill({ color: 0x04070d, alpha: 0.6 * alpha });

    // Team neon ring
    g.ellipse(rx, ry + 1, 22, 10).stroke({
      color: teamColor,
      width: b.isPlayer ? 2.4 : 1.8,
      alpha: (b.isPlayer ? 0.9 : 0.72) * alpha,
    });

    // Player highlight ring & Super-ready pulsing aura
    if (b.isPlayer) {
      g.ellipse(rx, ry + 1, 25.5, 11.8).stroke({
        color: 0xffffff,
        width: 1,
        alpha: 0.45 * alpha,
      });
    }

    if (b.superCharge >= 1) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
      g.ellipse(rx, ry + 1, 27 + pulse * 3, 12.5 + pulse * 1.5).stroke({
        color: 0xfbbf24,
        width: 1.8,
        alpha: (0.45 + pulse * 0.4) * alpha,
      });
    }

    // Speed buff ring
    if (b.speedBuffTimer > 0) {
      g.ellipse(rx, ry + 1, 29, 13.5).stroke({
        color: classColor,
        width: 1.5,
        alpha: 0.65 * alpha,
      });
    }

    // 5-second Spawn Protection ground ring
    if (b.spawnProtectTimer > 0) {
      const rapid = b.spawnProtectTimer <= 1.2;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (rapid ? 24 : 6));
      g.ellipse(rx, ry + 1, 31, 14.5).stroke({
        color: 0xe0f2fe,
        width: 2,
        alpha: (rapid ? 0.35 + pulse * 0.55 : 0.65 + pulse * 0.2) * alpha,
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
    hoverPhase: number
  ): void {
    g.clear();
    const classDef = CLASSES[b.classId];
    const classColor = parseHex(classDef.colorHex);
    const accentColor = parseHex(classDef.accentHex);

    // Subtle hovering bio-drone rhythm for Cyber-Medic
    if (b.classId === 'medic') {
      const dx = 24 + Math.cos(elapsed * 2.4 + hoverPhase) * 4;
      const dy = -56 + Math.sin(elapsed * 4.5 + hoverPhase) * 4;
      g.circle(dx, dy, 6.5)
        .fill({ color: 0x22f59a, alpha: 0.32 * alpha })
        .circle(dx, dy, 4.5)
        .stroke({ color: 0x86efac, width: 1.4, alpha: 0.85 * alpha });
    }

    // Directional muzzle / punch / cleave / slash flash on attack
    if (atkNorm > 0.02) {
      const flashAlpha = Math.sin(atkNorm * Math.PI) * alpha;
      const bodyCenterY = -28;
      if (b.classId === 'brawler') {
        // Neon-orange fist-impact shockwave & radial punch sparks
        const fistX = Math.cos(attackAngle) * 28;
        const fistY = bodyCenterY + Math.sin(attackAngle) * 22;
        const shockR = 16 + (1 - atkNorm) * 18;
        g.arc(0, bodyCenterY, 36, attackAngle - 0.72, attackAngle + 0.72).stroke({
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
        // Heavy golden-cyan hammer cleave arc trail
        const span = 1.8;
        g.arc(0, bodyCenterY, 44, attackAngle - span * 0.5, attackAngle + span * 0.5).stroke({
          color: 0xfbbf24,
          width: 8 * atkNorm + 3,
          alpha: 0.88 * flashAlpha,
          cap: 'round',
        });
        g.arc(0, bodyCenterY, 34, attackAngle - span * 0.45, attackAngle + span * 0.45).stroke({
          color: 0x38bdf8,
          width: 4,
          alpha: 0.85 * flashAlpha,
          cap: 'round',
        });
      } else if (b.classId === 'assassin') {
        // Intersecting twin magenta-violet X-cross slashes + venom spark
        const cx = Math.cos(attackAngle) * 24;
        const cy = bodyCenterY + Math.sin(attackAngle) * 20;
        const r = 24;
        g.moveTo(cx - Math.cos(attackAngle + 0.75) * r, cy - Math.sin(attackAngle + 0.75) * r)
          .lineTo(cx + Math.cos(attackAngle + 0.75) * r, cy + Math.sin(attackAngle + 0.75) * r)
          .moveTo(cx - Math.cos(attackAngle - 0.75) * r, cy - Math.sin(attackAngle - 0.75) * r)
          .lineTo(cx + Math.cos(attackAngle - 0.75) * r, cy + Math.sin(attackAngle - 0.75) * r)
          .stroke({ color: 0xf472b6, width: 4.5 * atkNorm + 1.5, alpha: 0.95 * flashAlpha, cap: 'round' });
        g.circle(cx, cy, 7).fill({ color: 0x4ade80, alpha: 0.65 * flashAlpha });
      } else if (isMelee) {
        // Jester Trickster Slash wide neon pink-cyan crescent sweep
        const span = 1.95;
        g.arc(0, bodyCenterY, 40, attackAngle - span * 0.5, attackAngle + span * 0.5).stroke({
          color: 0xff2ebd,
          width: 7 * atkNorm + 2,
          alpha: 0.9 * flashAlpha,
          cap: 'round',
        });
        g.arc(0, bodyCenterY, 31, attackAngle - span * 0.42, attackAngle + span * 0.42).stroke({
          color: 0x22e6ff,
          width: 3,
          alpha: 0.85 * flashAlpha,
          cap: 'round',
        });
      } else {
        const mx = Math.cos(attackAngle) * 26;
        const my = bodyCenterY + Math.sin(attackAngle) * 20;
        const muzzleR = 11 * atkNorm + 4;
        g.circle(mx, my, muzzleR).fill({ color: classColor, alpha: 0.48 * flashAlpha });
        g.circle(mx, my, muzzleR * 0.52).fill({ color: 0xffffff, alpha: 0.95 * flashAlpha });
        const fx = mx + Math.cos(attackAngle) * (14 * atkNorm + 4);
        const fy = my + Math.sin(attackAngle) * (14 * atkNorm + 4);
        g.moveTo(mx, my)
          .lineTo(fx, fy)
          .stroke({ color: accentColor, width: 3.5, alpha: 0.9 * flashAlpha, cap: 'round' });
      }
    }

    // Distinct glowing Super expansion / spin pop
    if (superNorm > 0.02) {
      const popFade = Math.sin(superNorm * Math.PI) * alpha;
      const ringR = 26 + (1 - superNorm) * 26;
      const spin = elapsed * 12;
      g.circle(0, -30, ringR)
        .fill({ color: classColor, alpha: 0.2 * popFade })
        .circle(0, -30, ringR)
        .stroke({ color: 0xfde047, width: 3, alpha: 0.92 * popFade });
      for (let k = 0; k < 4; k++) {
        const a = spin + (k * Math.PI) / 2;
        g.moveTo(Math.cos(a) * (ringR - 6), -30 + Math.sin(a) * (ringR - 6))
          .lineTo(Math.cos(a) * (ringR + 9), -30 + Math.sin(a) * (ringR + 9))
          .stroke({ color: accentColor, width: 2.4, alpha: 0.9 * popFade, cap: 'round' });
      }
    }

    // Burn flickering orange-amber flame aura
    if (b.burnTimer > 0) {
      const flicker = 0.5 + 0.5 * Math.sin(elapsed * 22);
      g.circle(0, -28, 25 + flicker * 3)
        .fill({ color: 0xff7b29, alpha: (0.14 + flicker * 0.1) * alpha })
        .circle(0, -28, 25 + flicker * 3)
        .stroke({ color: 0xfde047, width: 1.8, alpha: (0.45 + flicker * 0.3) * alpha });
    }

    // Poison toxic green/violet aura ring
    if (b.poisonTimer > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 10);
      g.circle(0, -26, 26 + pulse * 2.5)
        .fill({ color: 0x22c55e, alpha: (0.12 + pulse * 0.06) * alpha })
        .circle(0, -26, 26 + pulse * 2.5)
        .stroke({ color: 0x86efac, width: 1.6, alpha: (0.5 + pulse * 0.25) * alpha })
        .circle(0, -26, 21)
        .stroke({ color: 0xc084fc, width: 1.2, alpha: 0.45 * alpha });
    }

    // Out-of-combat emerald regeneration halo
    if (b.isRegenerating) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6.5);
      g.circle(0, -28, 28 + pulse * 3)
        .fill({ color: 0x22f59a, alpha: (0.12 + pulse * 0.08) * alpha })
        .circle(0, -28, 28 + pulse * 3)
        .stroke({ color: 0x22f59a, width: 1.8, alpha: (0.5 + pulse * 0.3) * alpha });
    }

    // 5-second Spawn Protection Bubble (translucent cyan-white hex/circle shield, rapid pulse in final 1.2s)
    if (b.spawnProtectTimer > 0) {
      const rapid = b.spawnProtectTimer <= 1.2;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (rapid ? 24 : 5.5));
      const bubbleAlpha = (rapid ? 0.25 + pulse * 0.65 : 0.72 + pulse * 0.2) * alpha;
      const r = 35 + (rapid ? pulse * 2.5 : 0);
      g.circle(0, -30, r)
        .fill({ color: 0x22e6ff, alpha: 0.12 * bubbleAlpha })
        .circle(0, -30, r)
        .stroke({ color: 0xe0f2fe, width: 2.2, alpha: bubbleAlpha });

      const hexR = r * 0.84;
      const rot = elapsed * 0.8;
      for (let k = 0; k < 6; k++) {
        const a = rot + (k * Math.PI) / 3;
        this.hexPts[k * 2] = Math.cos(a) * hexR;
        this.hexPts[k * 2 + 1] = -30 + Math.sin(a) * hexR;
      }
      g.poly(this.hexPts).stroke({ color: 0x22e6ff, width: 1.4, alpha: 0.65 * bubbleAlpha });
    }

    // Shield dome aura
    if (b.shieldTimer > 0 || b.shieldHp > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 7);
      g.circle(0, -30, 32 + pulse * 2)
        .fill({ color: 0x38bdf8, alpha: 0.14 * alpha })
        .circle(0, -30, 32 + pulse * 2)
        .stroke({ color: 0x7dd3fc, width: 2, alpha: (0.65 + pulse * 0.25) * alpha });
    }

    // ---- Gadget auras ----------------------------------------------------
    const gdef = GADGETS[b.gadgetId];

    // Aegis Bulwark: a directional shield arc in front of the mech.
    if (b.gadgetId === 'mech_bulwark' && b.gadget.active) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 8);
      const facing = b.gadget.aimAngle;
      const halfArc = Math.PI / 3;
      const arcR = 34 + pulse * 2;
      const segs = 12;
      for (let k = 0; k <= segs; k++) {
        const a = facing - halfArc + (k / segs) * halfArc * 2;
        const px = Math.cos(a) * arcR;
        const py = -30 + Math.sin(a) * arcR;
        if (k === 0) {
          g.moveTo(px, py);
        } else {
          g.lineTo(px, py);
        }
      }
      g.stroke({ color: 0x93c5fd, width: 4.5, alpha: (0.7 + pulse * 0.25) * alpha });
      g.circle(0, -30, arcR)
        .stroke({ color: 0xbfdbfe, width: 1.2, alpha: 0.28 * alpha });
    }

    // Damage Bank: a violet charge aura while banking.
    if (b.gadgetId === 'mech_damagebank' && b.gadget.active) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
      g.circle(0, -30, 30 + pulse * 3)
        .fill({ color: 0xa78bfa, alpha: 0.16 * alpha })
        .circle(0, -30, 30 + pulse * 3)
        .stroke({ color: 0xc4b5fd, width: 2, alpha: 0.6 * alpha });
    }

    // Cyber Scope: a targeting reticle around the hunter.
    if (b.gadgetId === 'hunter_scope' && b.gadget.active) {
      const rot = elapsed * 2.4;
      g.circle(0, -30, 36).stroke({ color: 0x38bdf8, width: 1.6, alpha: 0.55 * alpha });
      for (let k = 0; k < 4; k++) {
        const a = rot + (k * Math.PI) / 2;
        g.moveTo(Math.cos(a) * 30, -30 + Math.sin(a) * 30)
          .lineTo(Math.cos(a) * 42, -30 + Math.sin(a) * 42)
          .stroke({ color: 0xbae6fd, width: 2.2, alpha: 0.8 * alpha });
      }
    }

    // Frenzy / surge auras: a colored ring tinted by the gadget.
    if (
      b.gadget.active &&
      (b.gadgetId === 'assassin_dashfrenzy' ||
        b.gadgetId === 'assassin_poisonfrenzy' ||
        b.gadgetId === 'brawler_adrenaline' ||
        b.gadgetId === 'jester_luckydraw')
    ) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 9);
      const gc = parseHex(gdef.colorHex);
      g.circle(0, -30, 28 + pulse * 3)
        .stroke({ color: gc, width: 2.4, alpha: (0.5 + pulse * 0.35) * alpha });
    }

    // Proximity Mines: show the hunter's remaining charges above their head.
    if (b.gadgetId === 'hunter_mines' && b.gadget.charges > 0) {
      for (let k = 0; k < b.gadget.charges; k++) {
        g.circle(-10 + k * 10, -72, 3.4).fill({ color: 0xfb923c, alpha: 0.9 * alpha });
      }
    }

    // Stun spinning stars above head
    if (b.stunTimer > 0) {
      const rot = elapsed * 7;
      for (let s = 0; s < 3; s++) {
        const a = rot + (s * Math.PI * 2) / 3;
        const sx = Math.cos(a) * 16;
        const sy = -68 + Math.sin(a) * 5;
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
    alpha: number
  ): void {
    const topY = ry - spriteHeight - 8;
    vis.overheadContainer.position.set(rx, topY);
    vis.overheadContainer.alpha = alpha;

    const g = vis.hudGfx;
    g.clear();

    const maxAmmo = Math.max(1, Math.round(b.maxAmmo || 3));
    const barW = maxAmmo > 3 ? 68 : 60;
    const barH = 8;
    const x0 = -barW / 2;

    const hpPct = Math.max(0, Math.min(1, b.hp / Math.max(1, b.maxHp)));
    const isAlly = b.isPlayer || b.team === 'blue';
    const hpColor = b.isPlayer ? 0x22f59a : isAlly ? 0x38bdf8 : 0xff3b5c;

    // HP Bar dark comic-ink frame & fill
    g.roundRect(x0 - 1.5, -1.5, barW + 3, barH + 3, 3.5).fill({ color: 0x05080f, alpha: 0.92 });
    g.roundRect(x0, 0, barW, barH, 2.5).fill({ color: 0x162133, alpha: 0.95 });

    if (hpPct > 0) {
      const fillW = Math.max(3, barW * hpPct);
      g.roundRect(x0, 0, fillW, barH, 2.5).fill({ color: hpColor, alpha: 1 });
      g.roundRect(x0 + 1, 1, Math.max(1, fillW - 2), 2.5, 1).fill({
        color: 0xffffff,
        alpha: 0.28,
      });
    }

    // Shield HP overlay strip on top of HP bar
    if (b.shieldHp > 0) {
      const shieldPct = Math.min(1, b.shieldHp / Math.max(1, b.maxHp));
      g.roundRect(x0, 0, barW * shieldPct, 3, 1.5).fill({ color: 0x7dd3fc, alpha: 0.9 });
    }

    // Dynamic maxAmmo-segment bar beneath HP bar (1 for Hunter, 2 for Hazard, 3 for Brawler/Mech/Medic/Glitcher, 4 for Assassin, 5 for Jester)
    const ammoY = barH + 3;
    if (b.isPlayer) {
      const segGap = maxAmmo >= 5 ? 1.8 : 2.5;
      const segW = (barW - segGap * (maxAmmo - 1)) / maxAmmo;
      const segH = 5;
      const fullSlots = Math.floor(b.ammo + 0.0001);
      const frac = Math.max(0, Math.min(1, b.ammo - fullSlots));

      for (let s = 0; s < maxAmmo; s++) {
        const sx = x0 + s * (segW + segGap);
        g.roundRect(sx - 1, ammoY - 1, segW + 2, segH + 2, 2).fill({ color: 0x05080f, alpha: 0.9 });
        g.roundRect(sx, ammoY, segW, segH, 1.5).fill({ color: 0x1a2436, alpha: 0.95 });

        if (s < fullSlots) {
          g.roundRect(sx, ammoY, segW, segH, 1.5).fill({ color: 0xfacc15, alpha: 1 });
        } else if (s === fullSlots && frac > 0.02) {
          g.roundRect(sx, ammoY, segW * frac, segH, 1.5).fill({ color: 0xf59e0b, alpha: 0.65 });
        }
      }

      vis.ammoText.visible = true;
      vis.ammoText.text = `${Math.min(maxAmmo, fullSlots)}/${maxAmmo}`;
      vis.ammoText.position.set(x0 + barW + 4, ammoY + segH * 0.5);
    } else {
      vis.ammoText.visible = false;
    }

    // Name label above HP bar
    vis.nameText.text = b.name;
    vis.nameText.position.set(0, -4);

    // Core count badge if holding cores
    if (b.coresHeld > 0) {
      vis.coreText.visible = true;
      vis.coreText.text = `◆ ${b.coresHeld}`;
      vis.coreText.position.set(0, -17);
    } else {
      vis.coreText.visible = false;
    }

    // Jester Random Cyber-Box telegraphed icon above head & ground target
    this.drawJesterTelegraph(vis, b, elapsed);
  }

  private drawJesterTelegraph(vis: BrawlerVisual, b: BrawlerState, elapsed: number): void {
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

    const headOffsetY = b.coresHeld > 0 ? -38 : -26;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 14);
    const badgeColor = this.outcomeColor(outcome);

    // Overhead telegraphed Cyber-Box icon
    vis.telegraphGfx
      .roundRect(-24, headOffsetY - 18, 48, 18, 5)
      .fill({ color: 0x0b1020, alpha: 0.92 })
      .stroke({ color: badgeColor, width: 1.8, alpha: 0.85 + pulse * 0.15 });

    this.drawOutcomeSymbol(vis.telegraphGfx, -14, headOffsetY - 9, outcome, badgeColor);

    vis.telegraphText.visible = true;
    vis.telegraphText.text = label.toUpperCase().slice(0, 8);
    vis.telegraphText.style.fill = `#${badgeColor.toString(16).padStart(6, '0')}`;
    vis.telegraphText.position.set(6, headOffsetY - 2);

    // Ground target telegraph ring if box coordinates are provided
    if (box && box.active && (box.x !== 0 || box.y !== 0)) {
      vis.targetTelegraphGfx.visible = true;
      const tg = vis.targetTelegraphGfx;
      tg.clear();
      const radius = TILE_SIZE * 2.5;
      tg.circle(box.x, box.y, radius)
        .fill({ color: badgeColor, alpha: 0.08 + pulse * 0.07 })
        .circle(box.x, box.y, radius)
        .stroke({ color: badgeColor, width: 2.2, alpha: 0.65 + pulse * 0.3 });
      // Rotating cyber-box diamond at target center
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
          cx,
          cy - 5,
          cx + 1.8,
          cy - 1.8,
          cx + 5,
          cy,
          cx + 1.8,
          cy + 1.8,
          cx,
          cy + 5,
          cx - 1.8,
          cy + 1.8,
          cx - 5,
          cy,
          cx - 1.8,
          cy - 1.8,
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
    for (const vis of this.visuals.values()) {
      vis.groundGfx.destroy();
      vis.bodyContainer.destroy({ children: true });
      vis.overheadContainer.destroy({ children: true });
      vis.targetTelegraphGfx.destroy();
    }
    this.visuals.clear();
  }
}
