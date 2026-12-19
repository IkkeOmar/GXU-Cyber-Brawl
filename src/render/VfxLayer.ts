import { Container, Graphics, Text } from 'pixi.js';
import type {
  BrawlerState,
  ClassId,
  DamagePopup,
  GraphicsQuality,
  ParticleState,
  ProjectileState,
  SimulationEvent,
  TeamId,
  ZoneState,
} from '../types';
import type { LightPoolEmitter } from './EntityLayer';

interface TransientEffect {
  active: boolean;
  kind:
    | 'ring'
    | 'burst'
    | 'flash'
    | 'slam'
    | 'slash'
    | 'launch'
    | 'shard_burst'
    | 'chain_lightning'
    | 'thorns'
    | 'augment_pick'
    | 'phoenix_revive'
    | 'kill_ring'
    | 'impact_frame';
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  color: number;
  maxRadius: number;
  elapsed: number;
  duration: number;
  angle: number;
}

const MAX_TRANSIENTS = 72;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHex(hex: string | undefined, fallback = 0x22e6ff): number {
  if (!hex) return fallback;
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return Number.isNaN(n) ? fallback : n;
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

export class VfxLayer {
  public readonly groundContainer = new Container();
  public readonly additiveContainer = new Container();
  public readonly popupContainer = new Container();

  private readonly groundZonesGfx = new Graphics();
  private readonly shadowGfx = new Graphics();
  private readonly telegraphGfx = new Graphics();
  private readonly projGfx = new Graphics();
  private readonly transientGfx = new Graphics();
  private readonly particleGfx = new Graphics();

  private readonly transientPool: TransientEffect[] = [];
  private transientCursor = 0;

  private popupTexts = new Map<string, Text>();
  private textPool: Text[] = [];
  private readonly shurikenPts: number[] = new Array(16).fill(0);
  private readonly hexPts: number[] = new Array(12).fill(0);
  private readonly boxPts: number[] = new Array(8).fill(0);
  private readonly activePopupIds = new Set<string>();
  private readonly ownerById = new Map<string, BrawlerState>();
  private viewerTeam: TeamId = 'blue';
  private viewerClassId: ClassId = 'brawler';
  private quality: GraphicsQuality = 'high';

  constructor() {
    this.groundContainer.label = 'VfxGroundLayer';
    this.additiveContainer.label = 'VfxAdditiveLayer';
    this.popupContainer.label = 'VfxPopupLayer';

    this.groundZonesGfx.blendMode = 'add';
    this.telegraphGfx.blendMode = 'add';
    this.groundContainer.addChild(this.shadowGfx, this.groundZonesGfx, this.telegraphGfx);

    this.projGfx.blendMode = 'add';
    this.transientGfx.blendMode = 'add';
    this.particleGfx.blendMode = 'add';
    this.additiveContainer.addChild(this.projGfx, this.transientGfx, this.particleGfx);

    for (let i = 0; i < MAX_TRANSIENTS; i++) {
      this.transientPool.push({
        active: false,
        kind: 'ring',
        x: 0,
        y: 0,
        targetX: 0,
        targetY: 0,
        color: 0x22e6ff,
        maxRadius: 32,
        elapsed: 0,
        duration: 0.25,
        angle: 0,
      });
    }
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
  }

  private spawnTransient(
    kind: TransientEffect['kind'],
    x: number,
    y: number,
    color: number,
    maxRadius: number,
    duration: number,
    angle = 0,
    targetX = x,
    targetY = y
  ): void {
    const slot = this.transientPool[this.transientCursor];
    this.transientCursor = (this.transientCursor + 1) % MAX_TRANSIENTS;
    slot.active = true;
    slot.kind = kind;
    slot.x = x;
    slot.y = y;
    slot.targetX = targetX;
    slot.targetY = targetY;
    slot.color = color;
    slot.maxRadius = maxRadius;
    slot.elapsed = 0;
    slot.duration = duration;
    slot.angle = angle;
  }

  public pushEvents(events: SimulationEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const x = ev.x ?? 0;
      const y = ev.y ?? 0;
      switch (ev.type) {
        case 'flash':
          this.spawnTransient('flash', x, y, 0x22e6ff, 46, 0.32);
          break;
        case 'bomb':
          this.spawnTransient('burst', x, y, 0xff7b29, 102, 0.4);
          break;
        case 'laser':
          this.spawnTransient('ring', x, y, 0x22e6ff, 38, 0.24);
          break;
        case 'jumpPad':
          this.spawnTransient('launch', x, y, 0x22e6ff, 68, 0.42);
          break;
        case 'overcharge':
          this.spawnTransient('burst', x, y, 0xfacc15, 76, 0.44);
          break;
        case 'controlCapture':
          this.spawnTransient(
            'slam',
            x,
            y,
            ev.team === 'blue' ? 0x22e6ff : ev.team === 'red' ? 0xff3b5c : 0xfacc15,
            156,
            0.55
          );
          break;
        case 'multikill':
          this.spawnTransient(
            'shard_burst',
            x,
            y,
            ev.team === 'blue' ? 0x38bdf8 : 0xff3b5c,
            125,
            0.52
          );
          break;
        case 'waveStart':
          this.spawnTransient('ring', x, y, 0x22c55e, 140, 0.52);
          break;
        case 'waveClear':
          this.spawnTransient('burst', x, y, 0x22f59a, 150, 0.56);
          break;
        case 'bossSpawn':
          this.spawnTransient('slam', x, y, 0xef4444, 190, 0.62);
          break;
        case 'bossSlam':
          this.spawnTransient('slam', x, y, 0xff3b5c, 210, 0.56);
          this.spawnTransient('shard_burst', x, y, 0xfef08a, 165, 0.48);
          break;
        case 'supplyPickup':
          this.spawnTransient('flash', x, y, 0x22f59a, 54, 0.36);
          break;
        case 'hyperSurge':
          this.spawnTransient('slam', x, y, 0x22e6ff, 180, 0.6);
          break;
        case 'bountyClaimed':
          this.spawnTransient('shard_burst', x, y, 0xfacc15, 118, 0.52);
          break;
        case 'augmentPick':
          this.spawnTransient('augment_pick', x, y, 0xfacc15, 116, 0.52);
          break;
        case 'chainLightning':
          this.spawnTransient(
            'chain_lightning',
            x,
            y,
            0x22e6ff,
            32,
            0.26,
            0,
            ev.targetX ?? x + 36,
            ev.targetY ?? y
          );
          break;
        case 'thorns':
          this.spawnTransient('thorns', x, y, 0xfacc15, 54, 0.32);
          break;
        case 'phoenixRevive':
          this.spawnTransient('phoenix_revive', x, y, 0xfacc15, 196, 0.64);
          break;
        case 'gadget':
          this.spawnTransient('ring', x, y, 0x38bdf8, 44, 0.28);
          break;
        case 'super': {
          if (ev.classId === 'mech') {
            this.spawnTransient('slam', x, y, 0xfbbf24, 192, 0.48);
          } else if (ev.classId === 'assassin') {
            this.spawnTransient('slash', x, y, 0xf472b6, 76, 0.32);
          } else {
            const color =
              ev.classId === 'brawler'
                ? 0xff7b29
                : ev.classId === 'medic'
                  ? 0x22f59a
                  : ev.classId === 'glitcher'
                    ? 0xa855f7
                    : ev.classId === 'jester'
                      ? 0xff2ebd
                      : 0x22e6ff;
            this.spawnTransient('ring', x, y, color, 114, 0.44);
          }
          break;
        }
        case 'hit':
          this.spawnTransient('ring', x, y, 0xffffff, 26, 0.16);
          break;
        case 'heal':
          this.spawnTransient('ring', x, y, 0x22f59a, 34, 0.3);
          break;
        case 'corePickup':
          this.spawnTransient('ring', x, y, 0x22e6ff, 44, 0.35);
          break;
        case 'crateBreak':
          this.spawnCrateBreak(x, y);
          break;
        case 'crate_respawn':
          this.spawnTransient('flash', x, y, 0x67e8f9, 44, 0.36);
          break;
        case 'surge':
          this.spawnTransient('augment_pick', x, y, 0xc084fc, 150, 0.56);
          break;
        case 'emp':
          this.spawnTransient('slam', x, y, 0x38bdf8, 320, 0.7);
          this.spawnTransient('chain_lightning', x, y, 0x38bdf8, 32, 0.3, 0, x + 90, y - 40);
          break;
        case 'breachOpen':
          this.spawnTransient('slam', x, y, 0xff3b5c, 140, 0.5);
          break;
        case 'breachTear':
          this.spawnTransient('shard_burst', x, y, 0xfbbf24, 58, 0.34);
          break;
        case 'breachRepair':
          this.spawnTransient('flash', x, y, 0x86efac, 46, 0.32);
          break;
        case 'downed':
          this.spawnTransient('slam', x, y, 0xff3b5c, 120, 0.5);
          break;
        case 'revived':
          this.spawnTransient('burst', x, y, 0x22f59a, 132, 0.52);
          break;
        case 'bleedout':
          this.spawnTransient('shard_burst', x, y, 0x64748b, 96, 0.5);
          break;
        case 'buy':
          this.spawnTransient('augment_pick', x, y, 0xfacc15, 96, 0.44);
          break;
        case 'buyFail':
          this.spawnTransient('ring', x, y, 0xff3b5c, 46, 0.28);
          break;
        case 'roundStart':
        case 'specialRound':
          this.spawnTransient('ring', x, y, ev.type === 'specialRound' ? 0xff3b5c : 0x4ade80, 180, 0.6);
          break;
        case 'roundClear':
          this.spawnTransient('burst', x, y, 0x22f59a, 170, 0.6);
          break;
        case 'squadWipe':
          this.spawnTransient('slam', x, y, 0xff2b4a, 240, 0.7);
          break;
        case 'kill':
          this.spawnTransient('shard_burst', x, y, ev.team === 'blue' ? 0x22e6ff : 0xff3b5c, 98, 0.48);
          this.spawnTransient('impact_frame', x, y, 0xffffff, 30, 0.07);
          this.spawnTransient('kill_ring', x, y, ev.team === 'blue' ? 0x22e6ff : 0xff3b5c, 132, 0.46);
          break;
        default:
          break;
      }
    }
  }

  public spawnCrateBreak(x: number, y: number): void {
    this.spawnTransient('burst', x, y, 0xfbbf24, 62, 0.34);
  }

  public update(
    zones: ZoneState[],
    projectiles: ProjectileState[],
    particles: ParticleState[],
    popups: DamagePopup[],
    alpha: number,
    elapsed: number,
    dt: number,
    brawlers: readonly BrawlerState[] = [],
    viewerTeam: TeamId = 'blue',
    viewerClassId: ClassId = 'brawler',
    emitLightPool?: LightPoolEmitter
  ): void {
    this.ownerById.clear();
    for (let i = 0; i < brawlers.length; i++) {
      this.ownerById.set(brawlers[i].id, brawlers[i]);
    }
    this.viewerTeam = viewerTeam;
    this.viewerClassId = viewerClassId;
    this.drawZones(zones, elapsed, emitLightPool);
    this.drawProjectiles(projectiles, alpha, elapsed, emitLightPool);
    this.drawParticles(particles);
    this.drawTransients(dt);
    this.drawPopups(popups);
  }

  private drawZones(zones: ZoneState[], elapsed: number, emitLightPool?: LightPoolEmitter): void {
    const g = this.groundZonesGfx;
    g.clear();

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const lifePct = z.duration > 0 ? Math.max(0, 1 - z.elapsed / z.duration) : 1;
      const fade = Math.min(1, z.elapsed * 6) * Math.min(1, lifePct * 4);
      const isEnemy = z.team !== this.viewerTeam;

      switch (z.type) {
        case 'heal_ring': {
          const r = z.radius;
          const rot = elapsed * 1.1;
          g.circle(z.x, z.y, r)
            .fill({ color: 0x22f59a, alpha: 0.1 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0x22f59a, width: 2.6, alpha: 0.85 * fade })
            .circle(z.x, z.y, r * 0.78)
            .stroke({ color: 0x86efac, width: 1.4, alpha: 0.55 * fade });

          for (let k = 0; k < 6; k++) {
            const a = rot + (k * Math.PI) / 3;
            const nx = z.x + Math.cos(a) * (r * 0.89);
            const ny = z.y + Math.sin(a) * (r * 0.89);
            g.rect(nx - 2, ny - 6, 4, 12)
              .rect(nx - 6, ny - 2, 12, 4)
              .fill({ color: 0x22f59a, alpha: 0.85 * fade });
          }

          const droneY = z.y - 26 + Math.sin(elapsed * 5) * 4;
          g.circle(z.x, droneY, 10)
            .fill({ color: 0x22f59a, alpha: 0.35 * fade })
            .circle(z.x, droneY, 7)
            .stroke({ color: 0x86efac, width: 2, alpha: 0.95 * fade });
          break;
        }

        case 'shock_mine': {
          const r = z.radius;
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 14);
          const rimCol = isEnemy ? 0xff3b5c : 0x38bdf8;
          g.circle(z.x, z.y, r)
            .fill({ color: isEnemy ? 0xff3b5c : 0x22e6ff, alpha: (0.11 + pulse * 0.08) * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: rimCol, width: 2.6, alpha: 0.92 * fade })
            .circle(z.x, z.y, r * 0.55)
            .stroke({ color: 0x38bdf8, width: 1.5, alpha: 0.65 * fade });

          for (let k = 0; k < 5; k++) {
            const a = elapsed * 4.5 + (k * Math.PI * 2) / 5;
            const midA = a + 0.25 * Math.sin(elapsed * 19 + k);
            const x1 = z.x + Math.cos(a) * (r * 0.2);
            const y1 = z.y + Math.sin(a) * (r * 0.2);
            const xm = z.x + Math.cos(midA) * (r * 0.58);
            const ym = z.y + Math.sin(midA) * (r * 0.58);
            const x2 = z.x + Math.cos(a + 0.1) * (r * 0.95);
            const y2 = z.y + Math.sin(a + 0.1) * (r * 0.95);
            g.moveTo(x1, y1)
              .lineTo(xm, ym)
              .lineTo(x2, y2)
              .stroke({ color: 0x7dd3fc, width: 1.8, alpha: 0.85 * fade });
          }
          break;
        }

        case 'gravity_well': {
          const r = z.radius;
          const spin = elapsed * 3.8;
          g.circle(z.x, z.y, r)
            .fill({ color: 0xa855f7, alpha: 0.16 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: isEnemy ? 0xff3b5c : 0xc084fc, width: 2.8, alpha: 0.88 * fade });

          const steps = this.quality === 'low' ? 6 : 10;
          for (let arm = 0; arm < 4; arm++) {
            const baseA = spin + (arm * Math.PI) / 2;
            for (let s = 0; s < steps; s++) {
              const t0 = s / steps;
              const t1 = (s + 1) / steps;
              const r0 = r * (1 - t0 * 0.82);
              const r1 = r * (1 - t1 * 0.82);
              const a0 = baseA + t0 * 2.1;
              const a1 = baseA + t1 * 2.1;
              g.moveTo(z.x + Math.cos(a0) * r0, z.y + Math.sin(a0) * r0)
                .lineTo(z.x + Math.cos(a1) * r1, z.y + Math.sin(a1) * r1)
                .stroke({
                  color: arm % 2 === 0 ? 0xa855f7 : 0x22e6ff,
                  width: 2.2,
                  alpha: (0.4 + 0.55 * t1) * fade,
                });
            }
          }

          for (let k = 0; k < 4; k++) {
            const a = -spin * 0.4 + (k * Math.PI) / 2;
            const d = r * (0.88 - ((elapsed * 1.4) % 0.45));
            g.circle(z.x + Math.cos(a) * d, z.y + Math.sin(a) * d, 3.5).fill({
              color: 0x22e6ff,
              alpha: 0.9 * fade,
            });
          }
          g.circle(z.x, z.y, 18).fill({ color: 0x0b0518, alpha: 0.9 * fade });
          g.circle(z.x, z.y, 20).stroke({ color: 0xc084fc, width: 2.4, alpha: 0.95 * fade });
          if (emitLightPool && this.quality === 'high') {
            emitLightPool(z.x, z.y, r * 0.9, 0xa855f7, 0.25 * fade);
          }
          break;
        }

        case 'whirlwind': {
          const r = z.radius;
          const spin = elapsed * 14;
          g.circle(z.x, z.y, r).fill({ color: 0xff7b29, alpha: 0.14 * fade });
          for (let k = 0; k < 3; k++) {
            const a0 = spin + (k * Math.PI * 2) / 3;
            strokeArc(g, z.x, z.y, r * 0.92, a0, a0 + 1.35, {
              color: 0xff7b29,
              width: 5,
              alpha: 0.9 * fade,
              cap: 'round',
            });
            strokeArc(g, z.x, z.y, r * 0.65, a0 + 0.4, a0 + 1.5, {
              color: 0xffd166,
              width: 3,
              alpha: 0.8 * fade,
              cap: 'round',
            });
          }
          break;
        }

        case 'cluster_telegraph': {
          // Two-stage ground danger telegraph: translucent warning fill -> bright execution flash
          const r = z.radius;
          const progress = z.duration > 0 ? Math.min(1, z.elapsed / z.duration) : 0.5;
          const execFlash = progress > 0.84;
          const rimCol = execFlash ? 0xffffff : isEnemy ? 0xff3b5c : 0xff7b29;
          g.circle(z.x, z.y, r)
            .fill({ color: isEnemy ? 0xff3b5c : 0xff7b29, alpha: execFlash ? 0.34 : 0.12 + progress * 0.14 })
            .circle(z.x, z.y, r)
            .stroke({ color: rimCol, width: execFlash ? 3.4 : 2.2, alpha: 0.94 })
            .circle(z.x, z.y, r * progress)
            .fill({ color: execFlash ? 0xfef08a : 0xff7b29, alpha: execFlash ? 0.24 : 0.1 })
            .circle(z.x, z.y, r * progress)
            .stroke({ color: 0xfde047, width: 2.0, alpha: 0.92 });
          break;
        }

        case 'boss_slam_telegraph': {
          // Two-stage Boss Shockwave Slam telegraph (warning fill + hazard rim -> solid white-gold execution flash)
          const r = z.radius;
          const progress = z.duration > 0 ? Math.min(1, z.elapsed / z.duration) : 0.5;
          const execFlash = progress > 0.85;
          const warnCol = execFlash ? 0xfef08a : 0xff2b4a;

          g.circle(z.x, z.y, r)
            .fill({ color: 0xff2b4a, alpha: execFlash ? 0.36 : 0.11 + progress * 0.16 })
            .circle(z.x, z.y, r)
            .stroke({ color: warnCol, width: execFlash ? 4.2 : 2.6, alpha: 0.95 })
            .circle(z.x, z.y, Math.max(8, r * progress))
            .fill({ color: warnCol, alpha: execFlash ? 0.26 : 0.12 })
            .circle(z.x, z.y, Math.max(8, r * progress))
            .stroke({ color: 0xffffff, width: 2.2, alpha: 0.92 });

          for (let k = 0; k < 8; k++) {
            const a = elapsed * 1.4 + (k * Math.PI) / 4;
            g.moveTo(z.x + Math.cos(a) * (r - 12), z.y + Math.sin(a) * (r - 12))
              .lineTo(z.x + Math.cos(a) * (r + 5), z.y + Math.sin(a) * (r + 5))
              .stroke({ color: warnCol, width: 2.2, alpha: 0.9, cap: 'round' });
          }

          if (emitLightPool && this.quality !== 'low') {
            emitLightPool(z.x, z.y, r * 0.95, 0xff2b4a, execFlash ? 0.42 : 0.2 + progress * 0.16);
          }
          break;
        }

        case 'cryo_napalm': {
          // Hazard PvE Cryo-Napalm Mix: frosty cyan slow rim + burning molten napalm fissures
          const r = z.radius;
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 7 + z.x * 0.05);
          g.circle(z.x, z.y, r)
            .fill({ color: 0x0ea5e9, alpha: 0.14 * fade })
            .circle(z.x, z.y, r * 0.78)
            .fill({ color: 0xf97316, alpha: (0.14 + pulse * 0.06) * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0x38bdf8, width: 2.5, alpha: 0.85 * fade })
            .circle(z.x, z.y, r * 0.65)
            .stroke({ color: 0xfb923c, width: 1.6, alpha: 0.65 * fade });

          for (let k = 0; k < 6; k++) {
            const a = elapsed * 1.4 + (k * Math.PI) / 3;
            const d = r * (0.35 + 0.3 * Math.sin(elapsed * 3.5 + k));
            g.circle(z.x + Math.cos(a) * d, z.y + Math.sin(a) * d, 4.2).fill({
              color: k % 2 === 0 ? 0x7dd3fc : 0xfde047,
              alpha: 0.65 * fade,
            });
          }

          if (emitLightPool && this.quality === 'high') {
            emitLightPool(z.x, z.y, r * 0.9, 0x38bdf8, 0.18 * fade);
          }
          break;
        }

        case 'gadget_burn_field': {
          const r = z.radius;
          const color = parseHex(z.colorHex, 0xf97316);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.16 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: isEnemy ? 0xff3b5c : 0xfde047, width: 2.4, alpha: 0.84 * fade });
          for (let k = 0; k < 7; k++) {
            const a = elapsed * 2.2 + (k * Math.PI * 2) / 7;
            const wob = 0.55 + 0.3 * Math.sin(elapsed * 5 + k);
            g.circle(z.x + Math.cos(a) * r * 0.55 * wob, z.y + Math.sin(a) * r * 0.55 * wob, r * 0.16).fill({
              color: 0xfb923c,
              alpha: 0.4 * fade,
            });
          }
          break;
        }

        case 'gadget_mine': {
          if (isEnemy && this.viewerClassId !== 'assassin') {
            break;
          }
          const color = parseHex(z.colorHex, 0xfb923c);
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
          g.circle(z.x, z.y, 13)
            .fill({ color, alpha: (z.triggered ? 0.5 : 0.3) * fade })
            .circle(z.x, z.y, 13)
            .stroke({ color: isEnemy ? 0xff3b5c : 0xfdba74, width: 2, alpha: 0.88 * fade });
          g.circle(z.x, z.y, 4 + pulse * 3).fill({
            color: 0xfef3c7,
            alpha: (z.triggered ? 0.2 : 0.6 + pulse * 0.35) * fade,
          });
          break;
        }

        case 'gadget_toxic_flask': {
          const r = z.radius;
          const color = parseHex(z.colorHex, 0xa3e635);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.18 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: isEnemy ? 0xff3b5c : 0x84cc16, width: 2.2, alpha: 0.78 * fade });
          for (let k = 0; k < 5; k++) {
            const a = elapsed * 1.6 + (k * Math.PI * 2) / 5;
            const rr = r * (0.25 + (0.4 * ((k + Math.floor(elapsed * 2)) % 3)) / 3);
            g.circle(z.x + Math.cos(a) * rr, z.y + Math.sin(a) * rr, 4).fill({
              color: 0xd9f99d,
              alpha: 0.35 * fade,
            });
          }
          break;
        }

        case 'gadget_nano_barrier': {
          const r = z.radius;
          const color = parseHex(z.colorHex, 0x34d399);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.09 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color, width: 2, alpha: 0.55 * fade });
          const hexR = r * 0.42;
          for (let k = 0; k < 6; k++) {
            const a = elapsed * 0.6 + (k * Math.PI) / 3;
            this.hexPts[k * 2] = z.x + Math.cos(a) * hexR;
            this.hexPts[k * 2 + 1] = z.y + Math.sin(a) * hexR;
          }
          g.poly(this.hexPts).stroke({ color: 0x6ee7b7, width: 2.4, alpha: 0.75 * fade });
          break;
        }

        case 'gadget_firewall': {
          const r = z.radius;
          const color = parseHex(z.colorHex, 0x4ade80);
          g.circle(z.x, z.y, r).fill({ color, alpha: 0.08 * fade });
          for (let k = 0; k < 3; k++) {
            const off = (k - 1) * r * 0.28;
            const wob = Math.sin(elapsed * 4 + k) * 4;
            g.rect(z.x + off - 3, z.y - r * 0.8 + wob, 6, r * 1.6).fill({
              color: k === 1 ? 0xbbf7d0 : color,
              alpha: 0.42 * fade,
            });
          }
          g.circle(z.x, z.y, r * 0.85).stroke({ color: 0x86efac, width: 1.6, alpha: 0.45 * fade });
          break;
        }

        case 'cyber_box': {
          const r = z.radius;
          const isSmokeNova =
            z.jesterOutcome === 'smoke_invis' ||
            Boolean(z.telegraphLabel && z.telegraphLabel.toLowerCase().includes('smoke'));
          if (isSmokeNova) {
            const spin = elapsed * 1.8;
            g.circle(z.x, z.y, r)
              .fill({ color: 0x64748b, alpha: 0.22 * fade })
              .circle(z.x, z.y, r * 0.72)
              .fill({ color: 0xa855f7, alpha: 0.14 * fade })
              .circle(z.x, z.y, r)
              .stroke({ color: 0xc084fc, width: 2.2, alpha: 0.72 * fade });

            for (let k = 0; k < 5; k++) {
              const a = spin + (k * Math.PI * 2) / 5;
              g.circle(z.x + Math.cos(a) * (r * 0.48), z.y + Math.sin(a) * (r * 0.48), r * 0.3).fill({
                color: 0x94a3b8,
                alpha: 0.16 * fade,
              });
            }
          } else {
            const rot = elapsed * 4;
            const color = parseHex(z.colorHex, 0xff2ebd);
            g.circle(z.x, z.y, r)
              .fill({ color, alpha: 0.14 * fade })
              .circle(z.x, z.y, r)
              .stroke({ color: isEnemy ? 0xff3b5c : color, width: 2.4, alpha: 0.9 * fade });

            const cubeR = 16;
            for (let k = 0; k < 4; k++) {
              const a = rot + (k * Math.PI) / 2;
              this.boxPts[k * 2] = z.x + Math.cos(a) * cubeR;
              this.boxPts[k * 2 + 1] = z.y + Math.sin(a) * cubeR;
            }
            g.poly(this.boxPts).stroke({ color: 0x22e6ff, width: 2.2, alpha: 0.95 * fade });
          }
          break;
        }
      }
    }
  }

  /** Draw a multi-layered glowing tapered projectile trail (outer bloom + hot core). */
  private drawTaperedTrail(
    g: Graphics,
    rx: number,
    ry: number,
    angle: number,
    length: number,
    width: number,
    outerColor: number,
    coreColor: number
  ): void {
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const midX = rx - cosA * (length * 0.48);
    const midY = ry - sinA * (length * 0.48);
    const tailX = rx - cosA * length;
    const tailY = ry - sinA * length;

    // Outer soft tapered bloom
    g.moveTo(tailX, tailY)
      .lineTo(midX, midY)
      .stroke({ color: outerColor, width: width * 0.5, alpha: 0.28, cap: 'round' })
      .moveTo(midX, midY)
      .lineTo(rx, ry)
      .stroke({ color: outerColor, width: width * 1.15, alpha: 0.72, cap: 'round' });

    // Hot luminous inner core taper
    g.moveTo(midX, midY)
      .lineTo(rx, ry)
      .stroke({ color: coreColor, width: Math.max(1.5, width * 0.42), alpha: 0.95, cap: 'round' });
  }

  private drawProjectiles(
    projectiles: ProjectileState[],
    alpha: number,
    elapsed: number,
    emitLightPool?: LightPoolEmitter
  ): void {
    const g = this.projGfx;
    const sg = this.shadowGfx;
    const tg = this.telegraphGfx;
    g.clear();
    sg.clear();
    tg.clear();

    const emitProjLights = emitLightPool !== undefined && this.quality === 'high';

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.alive) continue;

      const rx = lerp(p.prevX, p.x, alpha);
      const ry = lerp(p.prevY, p.y, alpha);
      const color = parseHex(p.colorHex, 0x22e6ff);
      const isEnemy = p.team !== this.viewerTeam;

      switch (p.kind) {
        case 'grapple_hook': {
          const owner = this.ownerById.get(p.ownerId);
          if (owner) {
            g.moveTo(owner.x, owner.y)
              .lineTo(rx, ry)
              .stroke({ color: 0x64748b, width: 2.8, alpha: 0.85, cap: 'round' });
            g.moveTo(owner.x, owner.y)
              .lineTo(rx, ry)
              .stroke({ color: 0xa5f3fc, width: 1.3, alpha: 0.65, cap: 'round' });
          }
          g.circle(rx, ry, 7.5).fill({ color, alpha: 0.95 });
          g.circle(rx, ry, 4).fill({ color: 0xf0f9ff, alpha: 0.95 });
          break;
        }

        case 'wave_breaker': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 48, 8, parseHex(p.colorHex, 0xf97316), 0xfff7ed);
          g.circle(rx, ry, 14).stroke({ color: 0xffedd5, width: 2.6, alpha: 0.85 });
          g.circle(rx, ry, 6.5).fill({ color: 0xfff7ed, alpha: 0.96 });
          if (emitProjLights) emitLightPool(rx, ry, 34, 0xf97316, 0.28);
          break;
        }

        case 'damage_bank_bolt': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 56, 7.5, parseHex(p.colorHex, 0xa78bfa), 0xf5f3ff);
          g.circle(rx, ry, 8.5).fill({ color: 0xede9fe, alpha: 0.96 });
          if (emitProjLights) emitLightPool(rx, ry, 36, 0xa78bfa, 0.3);
          break;
        }

        case 'toxic_flask': {
          const t = p.flightDuration > 0 ? Math.min(1, p.elapsed / p.flightDuration) : 0.5;
          const heightOffset = p.lobbed ? Math.sin(t * Math.PI) * 52 : 0;
          if (p.lobbed) {
            sg.ellipse(rx, ry + 2, 9, 4.5).fill({ color: 0x04070d, alpha: 0.5 });
            const rad = p.aoeRadius || 68;
            tg.circle(p.targetX, p.targetY, rad)
              .stroke({ color: isEnemy ? 0xff3b5c : 0xa3e635, width: 2, alpha: 0.65 })
              .circle(p.targetX, p.targetY, rad * t)
              .fill({ color: 0xa3e635, alpha: 0.14 });
          }
          const py = ry - heightOffset;
          const fc = parseHex(p.colorHex, 0xa3e635);
          g.circle(rx, py, 9).fill({ color: fc, alpha: 0.9 });
          g.circle(rx, py, 5).fill({ color: 0xecfccb, alpha: 0.96 });
          g.circle(rx, py, 12.5).stroke({ color: 0x84cc16, width: 1.8, alpha: 0.65 });
          break;
        }

        case 'spotter_slug': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 34, 4.2, parseHex(p.colorHex, 0x67e8f9), 0xffffff);
          g.circle(rx, ry, 4.2).fill({ color: 0xcffafe, alpha: 0.96 });
          break;
        }

        case 'thermite_charge': {
          const t = p.flightDuration > 0 ? Math.min(1, p.elapsed / p.flightDuration) : 0.5;
          const heightOffset = p.lobbed ? Math.sin(t * Math.PI) * 58 : 0;
          if (p.lobbed) {
            sg.ellipse(rx, ry + 2, 11, 5.5).fill({ color: 0x04070d, alpha: 0.52 });
            const rad = p.aoeRadius || 84;
            tg.circle(p.targetX, p.targetY, rad)
              .fill({ color: isEnemy ? 0xff3b5c : 0xf97316, alpha: 0.1 + t * 0.14 })
              .circle(p.targetX, p.targetY, rad)
              .stroke({ color: isEnemy ? 0xff3b5c : 0xf97316, width: 2.2, alpha: 0.85 })
              .circle(p.targetX, p.targetY, rad * t)
              .stroke({ color: 0xfef08a, width: 1.8, alpha: 0.9 });
          }
          const py = ry - heightOffset;
          g.circle(rx, py, 13.5).fill({ color: 0xf97316, alpha: 0.58 });
          g.circle(rx, py, 8).fill({ color: 0xfef9c3, alpha: 0.96 });
          g.circle(rx, py, 17).stroke({ color: 0xfde68a, width: 2, alpha: 0.72 });
          if (emitProjLights) emitLightPool(rx, ry, 38, 0xf97316, 0.3);
          break;
        }

        case 'mirror_card': {
          const spin = elapsed * 12;
          this.drawTaperedTrail(g, rx, ry, p.angle, 26, 5, parseHex(p.colorHex, 0x22d3ee), 0xf0f9ff);
          const w = 10;
          const h = 14;
          g.moveTo(rx - w, ry - h)
            .lineTo(rx + w, ry - h)
            .lineTo(rx + w, ry + h)
            .lineTo(rx - w, ry + h)
            .closePath()
            .fill({ color: parseHex(p.colorHex, 0x22d3ee), alpha: 0.92 });
          g.circle(rx, ry, 4 + Math.sin(spin) * 1.5).fill({ color: 0xf0f9ff, alpha: 0.95 });
          break;
        }

        case 'railgun': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 72, 5.4, 0x22e6ff, 0xffffff);
          g.circle(rx, ry, 5.5).fill({ color: 0xe0f2fe, alpha: 0.98 });
          if (emitProjLights) emitLightPool(rx, ry, 34, 0x22e6ff, 0.28);
          break;
        }

        case 'laser_pierce': {
          g.moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0x22e6ff, width: 16, alpha: 0.55, cap: 'round' })
            .moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0x7dd3fc, width: 7.5, alpha: 0.88, cap: 'round' })
            .moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0xffffff, width: 3.0, alpha: 1, cap: 'round' });
          g.circle(rx, ry, 11).fill({ color: 0x22e6ff, alpha: 0.85 });
          if (emitProjLights) emitLightPool(rx, ry, 48, 0x22e6ff, 0.36);
          break;
        }

        case 'lob_bomb':
        case 'cluster_bomblet':
        case 'shock_mine_throw': {
          const t = p.flightDuration > 0 ? Math.min(1, p.elapsed / p.flightDuration) : 0.5;
          const arcH = p.kind === 'cluster_bomblet' ? 48 : p.kind === 'shock_mine_throw' ? 44 : 70;
          const heightOffset = Math.sin(t * Math.PI) * arcH;
          const projColor = p.kind === 'shock_mine_throw' ? 0x22e6ff : 0xff7b29;
          const coreColor = p.kind === 'shock_mine_throw' ? 0xe0f2fe : 0xfde047;
          const dangerColor = isEnemy ? 0xff3b5c : projColor;

          // Two-stage Ground Danger Telegraph at landing target (warning fill -> pre-impact flash)
          const landRadius = p.aoeRadius > 0 ? p.aoeRadius : p.kind === 'cluster_bomblet' ? 54 : 88;
          const execFlash = t > 0.85;
          tg.circle(p.targetX, p.targetY, landRadius)
            .fill({ color: dangerColor, alpha: execFlash ? 0.3 : 0.08 + t * 0.13 })
            .circle(p.targetX, p.targetY, landRadius)
            .stroke({ color: execFlash ? 0xffffff : dangerColor, width: execFlash ? 3.2 : 2.2, alpha: 0.78 + t * 0.22 })
            .circle(p.targetX, p.targetY, Math.max(4, landRadius * t))
            .fill({ color: coreColor, alpha: execFlash ? 0.2 : 0.07 })
            .circle(p.targetX, p.targetY, Math.max(4, landRadius * t))
            .stroke({ color: coreColor, width: 1.8, alpha: 0.9 });

          // Ground shadow underneath airborne canister
          const shScale = 1 - Math.sin(t * Math.PI) * 0.35;
          sg.ellipse(rx, ry + 2, 11 * shScale, 5.5 * shScale).fill({ color: 0x04070d, alpha: 0.5 });

          // Elevated projectile orb/canister
          const py = ry - heightOffset;
          g.circle(rx, py, p.kind === 'cluster_bomblet' ? 9.5 : 12.5).fill({
            color: projColor,
            alpha: 0.52,
          });
          g.circle(rx, py, p.kind === 'cluster_bomblet' ? 5.8 : 7.8).fill({
            color: coreColor,
            alpha: 0.96,
          });
          if (emitProjLights) emitLightPool(p.targetX, p.targetY, landRadius * 0.65, dangerColor, 0.16 + t * 0.16);
          break;
        }

        case 'medic_bolt': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 34, 6.2, 0x22f59a, 0xecfdf5);
          g.circle(rx, ry, 6.5).fill({ color: 0x86efac, alpha: 0.96 });
          if (emitProjLights) emitLightPool(rx, ry, 28, 0x22f59a, 0.24);
          break;
        }

        case 'jester_shot': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 32, 5.4, 0xff2ebd, 0xfdf2f8);
          g.circle(rx, ry, 6).fill({ color: 0xfbcfe8, alpha: 0.96 });
          if (emitProjLights) emitLightPool(rx, ry, 26, 0xff2ebd, 0.22);
          break;
        }

        case 'dagger_dash': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 42, 8.5, 0xc084fc, 0xf9a8d4);
          break;
        }

        case 'dagger_slash': {
          const r = Math.max(28, p.radius || 38);
          const arcSpan = 1.65;
          strokeArc(g, rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5, {
            color: 0xc084fc,
            width: 8,
            alpha: 0.9,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.78, p.angle - arcSpan * 0.45, p.angle + arcSpan * 0.45, {
            color: 0xf472b6,
            width: 4.2,
            alpha: 0.94,
            cap: 'round',
          });
          const cx = rx + Math.cos(p.angle) * (r * 0.55);
          const cy = ry + Math.sin(p.angle) * (r * 0.55);
          g.moveTo(cx - Math.cos(p.angle + 0.75) * 16, cy - Math.sin(p.angle + 0.75) * 16)
            .lineTo(cx + Math.cos(p.angle + 0.75) * 16, cy + Math.sin(p.angle + 0.75) * 16)
            .moveTo(cx - Math.cos(p.angle - 0.75) * 16, cy - Math.sin(p.angle - 0.75) * 16)
            .lineTo(cx + Math.cos(p.angle - 0.75) * 16, cy + Math.sin(p.angle - 0.75) * 16)
            .stroke({ color: 0xffffff, width: 2.2, alpha: 0.92, cap: 'round' });
          g.circle(cx, cy, 5).fill({ color: 0x4ade80, alpha: 0.85 });
          break;
        }

        case 'jester_slash': {
          const r = Math.max(30, p.radius || 46);
          const arcSpan = 1.95;
          strokeArc(g, rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5, {
            color: 0xff2ebd,
            width: 8.5,
            alpha: 0.92,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.76, p.angle - arcSpan * 0.42, p.angle + arcSpan * 0.42, {
            color: 0x22e6ff,
            width: 4.2,
            alpha: 0.9,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.92, p.angle - arcSpan * 0.34, p.angle + arcSpan * 0.34, {
            color: 0xffffff,
            width: 2.2,
            alpha: 0.92,
            cap: 'round',
          });
          break;
        }

        case 'venom_shuriken': {
          this.drawTaperedTrail(g, rx, ry, p.angle, 22, 4.2, 0x4ade80, 0xd8b4fe);
          const spin = elapsed * 20 + p.angle;
          const outerR = Math.max(10, p.radius * 0.78);
          const innerR = outerR * 0.34;
          for (let k = 0; k < 8; k++) {
            const a = spin + (k * Math.PI) / 4;
            const rad = k % 2 === 0 ? outerR : innerR;
            this.shurikenPts[k * 2] = rx + Math.cos(a) * rad;
            this.shurikenPts[k * 2 + 1] = ry + Math.sin(a) * rad;
          }
          g.poly(this.shurikenPts).fill({ color: 0xc084fc, alpha: 0.88 });
          g.poly(this.shurikenPts).stroke({ color: 0x4ade80, width: 1.8, alpha: 0.95 });
          g.circle(rx, ry, Math.max(3, innerR * 0.75)).fill({ color: 0x86efac, alpha: 0.98 });
          break;
        }

        case 'melee_cone': {
          const arcSpan = 1.25;
          const r = Math.max(24, p.radius || 34);
          strokeArc(g, rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5, {
            color: 0xff7b29,
            width: 8.5,
            alpha: 0.92,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.75, p.angle - arcSpan * 0.4, p.angle + arcSpan * 0.4, {
            color: 0xffd166,
            width: 3.6,
            alpha: 0.92,
            cap: 'round',
          });
          for (let k = -1; k <= 1; k++) {
            const sa = p.angle + k * 0.35;
            g.moveTo(rx + Math.cos(sa) * (r * 0.45), ry + Math.sin(sa) * (r * 0.45))
              .lineTo(rx + Math.cos(sa) * (r + 12), ry + Math.sin(sa) * (r + 12))
              .stroke({ color: 0xfde047, width: 2.2, alpha: 0.88, cap: 'round' });
          }
          break;
        }

        case 'cleave_arc': {
          const arcSpan = 1.75;
          const r = Math.max(28, p.radius || 38);
          strokeArc(g, rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5, {
            color: 0xfbbf24,
            width: 9.5,
            alpha: 0.92,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.75, p.angle - arcSpan * 0.42, p.angle + arcSpan * 0.42, {
            color: 0x38bdf8,
            width: 4.5,
            alpha: 0.88,
            cap: 'round',
          });
          strokeArc(g, rx, ry, r * 0.88, p.angle - arcSpan * 0.35, p.angle + arcSpan * 0.35, {
            color: 0xffffff,
            width: 2.2,
            alpha: 0.88,
            cap: 'round',
          });
          break;
        }

        default: {
          const spin = elapsed * 8;
          g.circle(rx, ry, Math.max(5, p.radius * 0.65)).fill({ color, alpha: 0.9 });
          g.circle(rx, ry, Math.max(8, p.radius)).stroke({
            color,
            width: 1.5,
            alpha: 0.6 + 0.2 * Math.sin(spin),
          });
          break;
        }
      }
    }
  }

  private drawParticles(particles: ParticleState[]): void {
    const g = this.particleGfx;
    g.clear();

    const step = this.quality === 'low' ? 2 : 1;
    for (let i = 0; i < particles.length; i += step) {
      const p = particles[i];
      const t = p.duration > 0 ? Math.min(1, p.elapsed / p.duration) : 1;
      const alpha = p.alpha * (1 - t);
      if (alpha <= 0.01) continue;

      const size = Math.max(1, lerp(p.size, p.endSize, t));
      const color = parseHex(p.colorHex, 0x22e6ff);

      if (p.shape === 'ring') {
        g.circle(p.x, p.y, size).stroke({ color, width: 2, alpha });
      } else if (p.shape === 'spark') {
        const dx = Math.cos(p.rotation) * size * 1.6;
        const dy = Math.sin(p.rotation) * size * 1.6;
        g.moveTo(p.x - dx, p.y - dy)
          .lineTo(p.x + dx, p.y + dy)
          .stroke({ color, width: Math.max(1.5, size * 0.45), alpha, cap: 'round' });
      } else if (p.shape === 'square') {
        g.rect(p.x - size * 0.5, p.y - size * 0.5, size, size).fill({ color, alpha });
      } else {
        g.circle(p.x, p.y, size).fill({ color, alpha });
      }
    }
  }

  private drawTransients(dt: number): void {
    const g = this.transientGfx;
    g.clear();

    for (let i = 0; i < MAX_TRANSIENTS; i++) {
      const fx = this.transientPool[i];
      if (!fx.active) continue;
      fx.elapsed += dt;
      if (fx.elapsed >= fx.duration) {
        fx.active = false;
        continue;
      }
      const t = fx.elapsed / fx.duration;
      const inv = 1 - t;
      const easeOut = 1 - inv * inv;
      const r = fx.maxRadius * (0.2 + 0.8 * easeOut);

      if (fx.kind === 'impact_frame') {
        g.circle(fx.x, fx.y, fx.maxRadius).fill({ color: 0xffffff, alpha: 0.95 * inv });
        g.circle(fx.x, fx.y, fx.maxRadius * 1.5).stroke({
          color: 0xffffff,
          width: 5 * inv,
          alpha: 0.9 * inv,
        });
      } else if (fx.kind === 'kill_ring') {
        g.ellipse(fx.x, fx.y + 2, r, r * 0.56).stroke({
          color: fx.color,
          width: 5 * inv + 1,
          alpha: 0.95 * inv,
        });
        g.ellipse(fx.x, fx.y + 2, r * 0.62, r * 0.35).stroke({
          color: 0xffffff,
          width: 2.4 * inv,
          alpha: 0.85 * inv,
        });
        g.ellipse(fx.x, fx.y + 2, r * 0.9, r * 0.5).fill({ color: fx.color, alpha: 0.12 * inv });
      } else if (fx.kind === 'shard_burst') {
        // Dramatic neon shard death / multikill finisher burst
        g.circle(fx.x, fx.y, r).fill({ color: fx.color, alpha: 0.2 * inv });
        g.circle(fx.x, fx.y, r).stroke({ color: fx.color, width: 4.5 * inv + 1, alpha: 0.95 * inv });
        g.circle(fx.x, fx.y, r * 0.55).stroke({ color: 0xffffff, width: 2.5 * inv, alpha: 0.85 * inv });
        const shards = this.quality === 'low' ? 6 : 12;
        for (let k = 0; k < shards; k++) {
          const a = (k * Math.PI * 2) / shards + (k % 2 === 0 ? 0.18 : -0.12);
          const d0 = r * (0.35 + 0.25 * (k % 2));
          const d1 = r * (0.95 + 0.35 * (k % 3 === 0 ? 1 : 0.4));
          g.moveTo(fx.x + Math.cos(a) * d0, fx.y + Math.sin(a) * d0)
            .lineTo(fx.x + Math.cos(a) * d1, fx.y + Math.sin(a) * d1)
            .stroke({
              color: k % 2 === 0 ? 0xffffff : fx.color,
              width: (k % 2 === 0 ? 3.2 : 2.2) * inv + 0.6,
              alpha: 0.94 * inv,
              cap: 'round',
            });
        }
      } else if (fx.kind === 'slam' || fx.kind === 'burst') {
        g.circle(fx.x, fx.y, r).fill({ color: fx.color, alpha: 0.22 * inv });
        g.circle(fx.x, fx.y, r).stroke({ color: fx.color, width: 4.5 * inv + 1, alpha: 0.92 * inv });
        g.circle(fx.x, fx.y, r * 0.72).stroke({ color: 0xffffff, width: 2 * inv, alpha: 0.7 * inv });
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4 + t * 0.4;
          g.moveTo(fx.x + Math.cos(a) * r * 0.58, fx.y + Math.sin(a) * r * 0.58)
            .lineTo(fx.x + Math.cos(a) * (r + 12), fx.y + Math.sin(a) * (r + 12))
            .stroke({ color: 0xffffff, width: 2, alpha: 0.78 * inv, cap: 'round' });
        }
      } else if (fx.kind === 'chain_lightning') {
        // Jagged cyan-lime EMP arc between (fx.x, fx.y) and (fx.targetX, fx.targetY)
        const dx = fx.targetX - fx.x;
        const dy = fx.targetY - fx.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / dist;
        const ny = dx / dist;
        const segs = 5;
        const jitterAmp = Math.min(18, dist * 0.16) * inv;

        // Outer cyan-lime electric glow bolt
        g.moveTo(fx.x, fx.y);
        for (let s = 1; s < segs; s++) {
          const frac = s / segs;
          const jag = Math.sin(fx.elapsed * 75 + s * 2.7 + fx.x * 0.1) * jitterAmp;
          g.lineTo(fx.x + dx * frac + nx * jag, fx.y + dy * frac + ny * jag);
        }
        g.lineTo(fx.targetX, fx.targetY).stroke({
          color: 0x4ade80,
          width: 6.2 * inv + 1.2,
          alpha: 0.85 * inv,
          cap: 'round',
        });

        // White-cyan core filament
        g.moveTo(fx.x, fx.y);
        for (let s = 1; s < segs; s++) {
          const frac = s / segs;
          const jag = Math.sin(fx.elapsed * 75 + s * 2.7 + fx.x * 0.1) * jitterAmp * 0.85;
          g.lineTo(fx.x + dx * frac + nx * jag, fx.y + dy * frac + ny * jag);
        }
        g.lineTo(fx.targetX, fx.targetY).stroke({
          color: 0xe0f2fe,
          width: 2.4 * inv + 0.6,
          alpha: 0.98 * inv,
          cap: 'round',
        });

        g.circle(fx.targetX, fx.targetY, 12 * inv + 4)
          .stroke({ color: 0x22e6ff, width: 2.2 * inv, alpha: 0.9 * inv });
      } else if (fx.kind === 'thorns') {
        // Bastion Protocol spiked golden-cyan counter-shock pulse ring
        g.circle(fx.x, fx.y, r).stroke({ color: 0x38bdf8, width: 3.2 * inv + 1, alpha: 0.88 * inv });
        const spikes = 8;
        for (let k = 0; k < spikes; k++) {
          const a = (k * Math.PI * 2) / spikes + t * 0.5;
          g.moveTo(fx.x + Math.cos(a) * (r * 0.72), fx.y + Math.sin(a) * (r * 0.72))
            .lineTo(fx.x + Math.cos(a) * (r + 10), fx.y + Math.sin(a) * (r + 10))
            .stroke({ color: 0xfacc15, width: 2.4 * inv + 0.6, alpha: 0.95 * inv, cap: 'round' });
        }
      } else if (fx.kind === 'augment_pick') {
        // Golden-cyan Cyber-Augment burst ring + inner hex flare
        g.circle(fx.x, fx.y, r)
          .fill({ color: 0xfacc15, alpha: 0.18 * inv })
          .circle(fx.x, fx.y, r)
          .stroke({ color: 0xfacc15, width: 4.5 * inv + 1, alpha: 0.95 * inv })
          .circle(fx.x, fx.y, r * 0.72)
          .stroke({ color: 0x22e6ff, width: 3 * inv + 0.8, alpha: 0.9 * inv });
        for (let k = 0; k < 6; k++) {
          const a = t * 2 + (k * Math.PI) / 3;
          g.circle(fx.x + Math.cos(a) * r * 0.85, fx.y + Math.sin(a) * r * 0.85, 3.6 * inv + 1).fill({
            color: k % 2 === 0 ? 0xfef08a : 0x38bdf8,
            alpha: 0.95 * inv,
          });
        }
      } else if (fx.kind === 'phoenix_revive') {
        // Dramatic golden-crimson EMP rebirth shockwave + rising phoenix ring
        g.circle(fx.x, fx.y, r)
          .fill({ color: 0xff3b5c, alpha: 0.18 * inv })
          .circle(fx.x, fx.y, r)
          .stroke({ color: 0xfacc15, width: 5.5 * inv + 1.2, alpha: 0.96 * inv })
          .circle(fx.x, fx.y, r * 0.72)
          .stroke({ color: 0xff3b5c, width: 3.4 * inv + 0.8, alpha: 0.9 * inv });
        // Rising golden-white phoenix halo ring
        const riseY = fx.y - t * 48;
        g.ellipse(fx.x, riseY, r * 0.42 + 12, r * 0.18 + 6).stroke({
          color: 0xfef08a,
          width: 3.2 * inv + 0.8,
          alpha: 0.95 * inv,
        });
        const rays = this.quality === 'low' ? 6 : 10;
        for (let k = 0; k < rays; k++) {
          const a = (k * Math.PI * 2) / rays + t * 0.8;
          g.moveTo(fx.x + Math.cos(a) * (r * 0.45), fx.y + Math.sin(a) * (r * 0.45))
            .lineTo(fx.x + Math.cos(a) * (r + 14), fx.y + Math.sin(a) * (r + 14))
            .stroke({
              color: k % 2 === 0 ? 0xfef08a : 0xff3b5c,
              width: 2.6 * inv + 0.6,
              alpha: 0.92 * inv,
              cap: 'round',
            });
        }
      } else if (fx.kind === 'launch') {
        // Jump Pad expanding dual cyber rings + upward wind streaks
        g.ellipse(fx.x, fx.y, r, r * 0.52).stroke({
          color: fx.color,
          width: 3.5 * inv + 1,
          alpha: 0.92 * inv,
        });
        g.ellipse(fx.x, fx.y - t * 28, r * 0.7, r * 0.36).stroke({
          color: 0xe0f2fe,
          width: 2.2 * inv,
          alpha: 0.85 * inv,
        });
      } else if (fx.kind === 'flash') {
        g.circle(fx.x, fx.y, r)
          .stroke({ color: fx.color, width: 3, alpha: 0.95 * inv })
          .circle(fx.x, fx.y, r * 0.55)
          .fill({ color: 0xe0f2fe, alpha: 0.42 * inv });
      } else if (fx.kind === 'slash') {
        g.moveTo(fx.x - r, fx.y - r * 0.5)
          .lineTo(fx.x + r, fx.y + r * 0.5)
          .moveTo(fx.x - r, fx.y + r * 0.5)
          .lineTo(fx.x + r, fx.y - r * 0.5)
          .stroke({ color: fx.color, width: 4.2 * inv + 1, alpha: 0.95 * inv, cap: 'round' });
      } else {
        g.circle(fx.x, fx.y, r).stroke({ color: fx.color, width: 2.6, alpha: 0.88 * inv });
      }
    }
  }

  private drawPopups(popups: DamagePopup[]): void {
    this.activePopupIds.clear();

    for (let i = 0; i < popups.length; i++) {
      const p = popups[i];
      this.activePopupIds.add(p.id);

      let txt = this.popupTexts.get(p.id);
      if (!txt) {
        txt = this.acquirePopupText();
        this.popupTexts.set(p.id, txt);
        this.popupContainer.addChild(txt);
      }

      const t = p.duration > 0 ? Math.min(1, p.elapsed / p.duration) : 0;
      const peak = p.kind === 'crit' ? 1.75 : p.kind === 'damage' ? 1.5 : 1.3;
      const scalePop =
        t < 0.14 ? 0.6 + (t / 0.14) * (peak - 0.6) : peak - (t - 0.14) * ((peak - 1) / 0.86);
      const alpha = t > 0.65 ? Math.max(0, 1 - (t - 0.65) / 0.35) : 1;

      txt.visible = true;
      if (txt.text !== p.text) txt.text = p.text;
      if (txt.style.fill !== p.colorHex) txt.style.fill = p.colorHex;
      const targetSize = p.kind === 'crit' ? 19 : p.kind === 'core' ? 15 : 14;
      if (txt.style.fontSize !== targetSize) txt.style.fontSize = targetSize;
      txt.position.set(p.x, p.y);
      txt.scale.set(scalePop);
      txt.alpha = alpha;
    }

    for (const [id, txt] of this.popupTexts.entries()) {
      if (!this.activePopupIds.has(id)) {
        txt.visible = false;
        txt.removeFromParent();
        this.popupTexts.delete(id);
        this.textPool.push(txt);
      }
    }
  }

  private acquirePopupText(): Text {
    const recycled = this.textPool.pop();
    if (recycled) return recycled;
    return new Text({
      text: '',
      style: {
        fontFamily: 'Orbitron, Rajdhani, sans-serif',
        fontSize: 14,
        fontWeight: '800',
        fill: '#ffffff',
        stroke: { color: '#05080f', width: 4 },
      },
      anchor: 0.5,
    });
  }

  public clear(): void {
    for (let i = 0; i < MAX_TRANSIENTS; i++) {
      this.transientPool[i].active = false;
    }
    this.groundZonesGfx.clear();
    this.shadowGfx.clear();
    this.telegraphGfx.clear();
    this.projGfx.clear();
    this.transientGfx.clear();
    this.particleGfx.clear();
    for (const txt of this.popupTexts.values()) {
      txt.visible = false;
      txt.removeFromParent();
      this.textPool.push(txt);
    }
    this.popupTexts.clear();
  }

  public destroy(): void {
    this.clear();
    for (const t of this.popupTexts.values()) t.destroy();
    for (const t of this.textPool) t.destroy();
    this.popupTexts.clear();
    this.textPool = [];
    this.groundContainer.destroy({ children: true });
    this.additiveContainer.destroy({ children: true });
    this.popupContainer.destroy({ children: true });
  }
}
