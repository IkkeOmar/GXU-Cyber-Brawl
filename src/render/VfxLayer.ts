import { Container, Graphics, Text } from 'pixi.js';
import type {
  BrawlerState,
  ClassId,
  DamagePopup,
  ParticleState,
  ProjectileState,
  SimulationEvent,
  TeamId,
  ZoneState,
} from '../types';

interface TransientEffect {
  kind: 'ring' | 'burst' | 'flash' | 'slam' | 'slash';
  x: number;
  y: number;
  color: number;
  maxRadius: number;
  elapsed: number;
  duration: number;
  angle: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHex(hex: string | undefined, fallback = 0x22e6ff): number {
  if (!hex) return fallback;
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return Number.isNaN(n) ? fallback : n;
}

export class VfxLayer {
  public readonly groundContainer = new Container();
  public readonly additiveContainer = new Container();
  public readonly popupContainer = new Container();

  private readonly groundZonesGfx = new Graphics();
  private readonly shadowGfx = new Graphics();
  private readonly projGfx = new Graphics();
  private readonly transientGfx = new Graphics();
  private readonly particleGfx = new Graphics();

  private transientEffects: TransientEffect[] = [];
  private popupTexts = new Map<string, Text>();
  private textPool: Text[] = [];
  private readonly shurikenPts: number[] = new Array(16).fill(0);
  private readonly activePopupIds = new Set<string>();
  /** Owner lookup for gadget projectiles that draw a chain back to their owner. */
  private readonly ownerById = new Map<string, BrawlerState>();
  /** The team and class of the local player, for visibility rules. */
  private viewerTeam: TeamId = 'blue';
  private viewerClassId: ClassId = 'brawler';

  constructor() {
    this.groundContainer.label = 'VfxGroundLayer';
    this.additiveContainer.label = 'VfxAdditiveLayer';
    this.popupContainer.label = 'VfxPopupLayer';

    this.groundZonesGfx.blendMode = 'add';
    this.groundContainer.addChild(this.shadowGfx, this.groundZonesGfx);

    this.projGfx.blendMode = 'add';
    this.transientGfx.blendMode = 'add';
    this.particleGfx.blendMode = 'add';
    this.additiveContainer.addChild(this.projGfx, this.transientGfx, this.particleGfx);
  }

  public pushEvents(events: SimulationEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const x = ev.x ?? 0;
      const y = ev.y ?? 0;
      switch (ev.type) {
        case 'flash':
          this.transientEffects.push({
            kind: 'flash',
            x,
            y,
            color: 0x22e6ff,
            maxRadius: 44,
            elapsed: 0,
            duration: 0.32,
            angle: 0,
          });
          break;
        case 'bomb':
          this.transientEffects.push({
            kind: 'burst',
            x,
            y,
            color: 0xff7b29,
            maxRadius: 96,
            elapsed: 0,
            duration: 0.38,
            angle: 0,
          });
          break;
        case 'laser':
          this.transientEffects.push({
            kind: 'ring',
            x,
            y,
            color: 0x22e6ff,
            maxRadius: 36,
            elapsed: 0,
            duration: 0.24,
            angle: 0,
          });
          break;
        case 'super': {
          if (ev.classId === 'mech') {
            this.transientEffects.push({
              kind: 'slam',
              x,
              y,
              color: 0xfbbf24,
              maxRadius: 192,
              elapsed: 0,
              duration: 0.48,
              angle: 0,
            });
          } else if (ev.classId === 'assassin') {
            this.transientEffects.push({
              kind: 'slash',
              x,
              y,
              color: 0xf472b6,
              maxRadius: 72,
              elapsed: 0,
              duration: 0.3,
              angle: 0,
            });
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
            this.transientEffects.push({
              kind: 'ring',
              x,
              y,
              color,
              maxRadius: 110,
              elapsed: 0,
              duration: 0.42,
              angle: 0,
            });
          }
          break;
        }
        case 'hit':
          this.transientEffects.push({
            kind: 'ring',
            x,
            y,
            color: 0xffffff,
            maxRadius: 24,
            elapsed: 0,
            duration: 0.16,
            angle: 0,
          });
          break;
        case 'heal':
          this.transientEffects.push({
            kind: 'ring',
            x,
            y,
            color: 0x22f59a,
            maxRadius: 34,
            elapsed: 0,
            duration: 0.3,
            angle: 0,
          });
          break;
        case 'corePickup':
          this.transientEffects.push({
            kind: 'ring',
            x,
            y,
            color: 0x22e6ff,
            maxRadius: 42,
            elapsed: 0,
            duration: 0.35,
            angle: 0,
          });
          break;
        case 'crateBreak':
          this.spawnCrateBreak(x, y);
          break;
        case 'crate_respawn':
          this.transientEffects.push({
            kind: 'flash',
            x,
            y,
            color: 0x67e8f9,
            maxRadius: 42,
            elapsed: 0,
            duration: 0.36,
            angle: 0,
          });
          break;
        case 'kill':
          this.transientEffects.push({
            kind: 'burst',
            x,
            y,
            color: ev.team === 'blue' ? 0x22e6ff : 0xff3b5c,
            maxRadius: 84,
            elapsed: 0,
            duration: 0.45,
            angle: 0,
          });
          break;
        default:
          break;
      }
    }
  }

  public spawnCrateBreak(x: number, y: number): void {
    this.transientEffects.push({
      kind: 'burst',
      x,
      y,
      color: 0xfbbf24,
      maxRadius: 60,
      elapsed: 0,
      duration: 0.34,
      angle: 0,
    });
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
    viewerClassId: ClassId = 'brawler'
  ): void {
    this.ownerById.clear();
    for (let i = 0; i < brawlers.length; i++) {
      this.ownerById.set(brawlers[i].id, brawlers[i]);
    }
    this.viewerTeam = viewerTeam;
    this.viewerClassId = viewerClassId;
    this.drawZones(zones, elapsed);
    this.drawProjectiles(projectiles, alpha, elapsed);
    this.drawParticles(particles);
    this.drawTransients(dt);
    this.drawPopups(popups);
  }

  private drawZones(zones: ZoneState[], elapsed: number): void {
    const g = this.groundZonesGfx;
    g.clear();

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const lifePct = z.duration > 0 ? Math.max(0, 1 - z.elapsed / z.duration) : 1;
      const fade = Math.min(1, z.elapsed * 6) * Math.min(1, lifePct * 4);

      switch (z.type) {
        case 'heal_ring': {
          // Cyber-Medic Heal Drone 3.5-tile emerald green rune ring + hovering drone
          const r = z.radius;
          const rot = elapsed * 1.1;
          g.circle(z.x, z.y, r)
            .fill({ color: 0x22f59a, alpha: 0.1 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0x22f59a, width: 2.6, alpha: 0.85 * fade })
            .circle(z.x, z.y, r * 0.78)
            .stroke({ color: 0x86efac, width: 1.4, alpha: 0.55 * fade });

          // Rotating rune crosses around ring
          for (let k = 0; k < 6; k++) {
            const a = rot + (k * Math.PI) / 3;
            const nx = z.x + Math.cos(a) * (r * 0.89);
            const ny = z.y + Math.sin(a) * (r * 0.89);
            g.rect(nx - 2, ny - 6, 4, 12)
              .rect(nx - 6, ny - 2, 12, 4)
              .fill({ color: 0x22f59a, alpha: 0.85 * fade });
          }

          // Hovering green Heal Drone in additive layer
          const droneY = z.y - 26 + Math.sin(elapsed * 5) * 4;
          g.circle(z.x, droneY, 10)
            .fill({ color: 0x22f59a, alpha: 0.35 * fade })
            .circle(z.x, droneY, 7)
            .stroke({ color: 0x86efac, width: 2, alpha: 0.95 * fade });
          break;
        }

        case 'shock_mine': {
          // Glitcher Shock Mine persistent electric blue hazard zone
          const r = z.radius;
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 14);
          g.circle(z.x, z.y, r)
            .fill({ color: 0x22e6ff, alpha: (0.12 + pulse * 0.08) * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0x38bdf8, width: 2.4, alpha: 0.9 * fade })
            .circle(z.x, z.y, r * 0.55)
            .stroke({ color: 0xa3e635, width: 1.5, alpha: 0.6 * fade });

          // Crackling lightning bolts inside zone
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
          // Glitcher Gravity Well 4-tile purple swirling vortex
          const r = z.radius;
          const spin = elapsed * 3.8;
          g.circle(z.x, z.y, r)
            .fill({ color: 0xa855f7, alpha: 0.16 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0xc084fc, width: 2.5, alpha: 0.85 * fade });

          // Swirling spiral arcs
          for (let arm = 0; arm < 4; arm++) {
            const baseA = spin + (arm * Math.PI) / 2;
            const steps = 10;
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

          // Inward pull chevrons + core singularity
          for (let k = 0; k < 4; k++) {
            const a = -spin * 0.4 + (k * Math.PI) / 2;
            const d = r * (0.88 - ((elapsed * 1.4) % 0.45));
            const px = z.x + Math.cos(a) * d;
            const py = z.y + Math.sin(a) * d;
            g.circle(px, py, 3.5).fill({ color: 0x22e6ff, alpha: 0.9 * fade });
          }
          g.circle(z.x, z.y, 18).fill({ color: 0x0b0518, alpha: 0.9 * fade });
          g.circle(z.x, z.y, 20).stroke({ color: 0xc084fc, width: 2.4, alpha: 0.95 * fade });
          break;
        }

        case 'whirlwind': {
          // Cyber-Brawler Whirlwind Spin orange rotating arcs
          const r = z.radius;
          const spin = elapsed * 14;
          g.circle(z.x, z.y, r).fill({ color: 0xff7b29, alpha: 0.14 * fade });
          for (let k = 0; k < 3; k++) {
            const a0 = spin + (k * Math.PI * 2) / 3;
            g.arc(z.x, z.y, r * 0.92, a0, a0 + 1.35).stroke({
              color: 0xff7b29,
              width: 5,
              alpha: 0.9 * fade,
              cap: 'round',
            });
            g.arc(z.x, z.y, r * 0.65, a0 + 0.4, a0 + 1.5).stroke({
              color: 0xffd166,
              width: 3,
              alpha: 0.8 * fade,
              cap: 'round',
            });
          }
          break;
        }

        case 'cluster_telegraph': {
          const r = z.radius;
          const progress = z.duration > 0 ? Math.min(1, z.elapsed / z.duration) : 0.5;
          g.circle(z.x, z.y, r)
            .fill({ color: 0xff7b29, alpha: 0.18 })
            .circle(z.x, z.y, r)
            .stroke({ color: 0xff3b5c, width: 2.2, alpha: 0.9 })
            .circle(z.x, z.y, r * progress)
            .stroke({ color: 0xfde047, width: 1.8, alpha: 0.85 });
          break;
        }

        case 'gadget_burn_field': {
          // Burn Mode: a churning fire field.
          const r = z.radius;
          const color = parseHex(z.colorHex, 0xf97316);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.16 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0xfde047, width: 2.4, alpha: 0.8 * fade });
          for (let k = 0; k < 7; k++) {
            const a = elapsed * 2.2 + (k * Math.PI * 2) / 7;
            const wob = 0.55 + 0.3 * Math.sin(elapsed * 5 + k);
            const fx = z.x + Math.cos(a) * r * 0.55 * wob;
            const fy = z.y + Math.sin(a) * r * 0.55 * wob;
            g.circle(fx, fy, r * 0.16).fill({ color: 0xfb923c, alpha: 0.4 * fade });
          }
          break;
        }

        case 'gadget_mine': {
          // Proximity Mine: a small pulsing disc.
          // Mines are invisible to the enemy team — only the Neon Assassin
          // (Rogue) can spot them.
          if (z.team !== this.viewerTeam && this.viewerClassId !== 'assassin') {
            break;
          }
          const color = parseHex(z.colorHex, 0xfb923c);
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
          g.circle(z.x, z.y, 13)
            .fill({ color, alpha: (z.triggered ? 0.5 : 0.3) * fade })
            .circle(z.x, z.y, 13)
            .stroke({ color: 0xfdba74, width: 2, alpha: 0.85 * fade });
          g.circle(z.x, z.y, 4 + pulse * 3).fill({
            color: 0xfef3c7,
            alpha: (z.triggered ? 0.2 : 0.6 + pulse * 0.35) * fade,
          });
          break;
        }

        case 'gadget_toxic_flask': {
          // Toxic Flask pool: bubbling venom.
          const r = z.radius;
          const color = parseHex(z.colorHex, 0xa3e635);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.18 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color: 0x84cc16, width: 2.2, alpha: 0.7 * fade });
          for (let k = 0; k < 5; k++) {
            const a = elapsed * 1.6 + (k * Math.PI * 2) / 5;
            const rr = r * (0.25 + 0.4 * ((k + Math.floor(elapsed * 2)) % 3) / 3);
            g.circle(z.x + Math.cos(a) * rr, z.y + Math.sin(a) * rr, 4).fill({
              color: 0xd9f99d,
              alpha: 0.35 * fade,
            });
          }
          break;
        }

        case 'gadget_nano_barrier': {
          // Nano Barrier: a translucent hex shield field.
          const r = z.radius;
          const color = parseHex(z.colorHex, 0x34d399);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.09 * fade })
            .circle(z.x, z.y, r)
            .stroke({ color, width: 2, alpha: 0.5 * fade });
          const hexR = r * 0.42;
          const pts: number[] = [];
          for (let k = 0; k < 6; k++) {
            const a = elapsed * 0.6 + (k * Math.PI) / 3;
            pts.push(z.x + Math.cos(a) * hexR, z.y + Math.sin(a) * hexR);
          }
          g.poly(pts).stroke({ color: 0x6ee7b7, width: 2.4, alpha: 0.75 * fade });
          break;
        }

        case 'gadget_firewall': {
          // Firewall: a vertical-ish energy barrier.
          const r = z.radius;
          const color = parseHex(z.colorHex, 0x4ade80);
          g.circle(z.x, z.y, r)
            .fill({ color, alpha: 0.08 * fade });
          for (let k = 0; k < 3; k++) {
            const off = (k - 1) * r * 0.28;
            const wob = Math.sin(elapsed * 4 + k) * 4;
            g.rect(z.x + off - 3, z.y - r * 0.8 + wob, 6, r * 1.6).fill({
              color: k === 1 ? 0xbbf7d0 : color,
              alpha: 0.42 * fade,
            });
          }
          g.circle(z.x, z.y, r * 0.85).stroke({ color: 0x86efac, width: 1.6, alpha: 0.4 * fade });
          break;
        }

        case 'cyber_box': {
          const r = z.radius;
          const isSmokeNova =
            z.jesterOutcome === 'smoke_invis' ||
            Boolean(z.telegraphLabel && z.telegraphLabel.toLowerCase().includes('smoke'));
          if (isSmokeNova) {
            // Shadow Smoke Nova / Smoke Invisibility stealth cloud
            const spin = elapsed * 1.8;
            g.circle(z.x, z.y, r)
              .fill({ color: 0x64748b, alpha: 0.22 * fade })
              .circle(z.x, z.y, r * 0.72)
              .fill({ color: 0xa855f7, alpha: 0.14 * fade })
              .circle(z.x, z.y, r)
              .stroke({ color: 0xc084fc, width: 2.2, alpha: 0.72 * fade });

            for (let k = 0; k < 5; k++) {
              const a = spin + (k * Math.PI * 2) / 5;
              const wx = z.x + Math.cos(a) * (r * 0.48);
              const wy = z.y + Math.sin(a) * (r * 0.48);
              g.circle(wx, wy, r * 0.3).fill({ color: 0x94a3b8, alpha: 0.16 * fade });
            }
          } else {
            const rot = elapsed * 4;
            const color = parseHex(z.colorHex, 0xff2ebd);
            g.circle(z.x, z.y, r)
              .fill({ color, alpha: 0.14 * fade })
              .circle(z.x, z.y, r)
              .stroke({ color, width: 2.4, alpha: 0.88 * fade });

            const cubeR = 16;
            const pts: number[] = [];
            for (let k = 0; k < 4; k++) {
              const a = rot + (k * Math.PI) / 2;
              pts.push(z.x + Math.cos(a) * cubeR, z.y + Math.sin(a) * cubeR);
            }
            g.poly(pts).stroke({ color: 0x22e6ff, width: 2.2, alpha: 0.95 * fade });
          }
          break;
        }
      }
    }
  }

  private drawProjectiles(projectiles: ProjectileState[], alpha: number, elapsed: number): void {
    const g = this.projGfx;
    const sg = this.shadowGfx;
    g.clear();
    sg.clear();

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.alive) continue;

      const rx = lerp(p.prevX, p.x, alpha);
      const ry = lerp(p.prevY, p.y, alpha);
      const color = parseHex(p.colorHex, 0x22e6ff);

      switch (p.kind) {
        case 'grapple_hook': {
          // Grapple Hook: a chain from the owner to the hook head.
          const owner = this.ownerById.get(p.ownerId);
          const color = parseHex(p.colorHex, 0x22e6ff);
          if (owner) {
            g.moveTo(owner.x, owner.y)
              .lineTo(rx, ry)
              .stroke({ color: 0x64748b, width: 2.6, alpha: 0.85, cap: 'round' });
            g.moveTo(owner.x, owner.y)
              .lineTo(rx, ry)
              .stroke({ color: 0xa5f3fc, width: 1.2, alpha: 0.6, cap: 'round' });
          }
          g.circle(rx, ry, 7).fill({ color, alpha: 0.95 });
          g.circle(rx, ry, 4).fill({ color: 0xf0f9ff, alpha: 0.95 });
          break;
        }

        case 'wave_breaker': {
          // Wave Breaker: a heavy slug with a wide shock ring.
          const color = parseHex(p.colorHex, 0xf97316);
          const tailLen = 40;
          const tx = rx - Math.cos(p.angle) * tailLen;
          const ty = ry - Math.sin(p.angle) * tailLen;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color, width: 7, alpha: 0.9, cap: 'round' });
          g.circle(rx, ry, 14).stroke({ color: 0xffedd5, width: 2.6, alpha: 0.8 });
          g.circle(rx, ry, 6).fill({ color: 0xfff7ed, alpha: 0.95 });
          break;
        }

        case 'damage_bank_bolt': {
          // Damage Bank discharge: a violet beam.
          const color = parseHex(p.colorHex, 0xa78bfa);
          const tailLen = 46;
          const tx = rx - Math.cos(p.angle) * tailLen;
          const ty = ry - Math.sin(p.angle) * tailLen;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color, width: 6, alpha: 0.9, cap: 'round' });
          g.circle(rx, ry, 8).fill({ color: 0xede9fe, alpha: 0.95 });
          break;
        }

        case 'toxic_flask': {
          // Toxic Flask: a spinning green flask.
          const color = parseHex(p.colorHex, 0xa3e635);
          g.circle(rx, ry, 9).fill({ color, alpha: 0.9 });
          g.circle(rx, ry, 5).fill({ color: 0xecfccb, alpha: 0.95 });
          g.circle(rx, ry, 12).stroke({ color: 0x84cc16, width: 1.8, alpha: 0.6 });
          break;
        }

        case 'spotter_slug': {
          // Spotter Rounds: a small cyan tracer.
          const color = parseHex(p.colorHex, 0x67e8f9);
          const tailLen = 26;
          const tx = rx - Math.cos(p.angle) * tailLen;
          const ty = ry - Math.sin(p.angle) * tailLen;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color, width: 3.4, alpha: 0.9, cap: 'round' });
          g.circle(rx, ry, 4).fill({ color: 0xcffafe, alpha: 0.95 });
          break;
        }

        case 'thermite_charge': {
          // Thermite Charge: a burning white-hot core.
          g.circle(rx, ry, 13).fill({ color: 0xf97316, alpha: 0.55 });
          g.circle(rx, ry, 8).fill({ color: 0xfef9c3, alpha: 0.95 });
          g.circle(rx, ry, 17).stroke({ color: 0xfde68a, width: 2, alpha: 0.7 });
          break;
        }

        case 'mirror_card': {
          // Mirror Shot: a spinning card.
          const color = parseHex(p.colorHex, 0x22d3ee);
          const spin = elapsed * 12;
          const w = 11;
          const h = 15;
          g.moveTo(rx - w, ry - h)
            .lineTo(rx + w, ry - h)
            .lineTo(rx + w, ry + h)
            .lineTo(rx - w, ry + h)
            .closePath()
            .fill({ color, alpha: 0.92 });
          g.circle(rx, ry, 4 + Math.sin(spin) * 1.5).fill({ color: 0xf0f9ff, alpha: 0.9 });
          break;
        }

        case 'railgun': {
          const tailLen = 58;
          const tx = rx - Math.cos(p.angle) * tailLen;
          const ty = ry - Math.sin(p.angle) * tailLen;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0x22e6ff, width: 4.5, alpha: 0.9, cap: 'round' })
            .moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0xffffff, width: 1.8, alpha: 0.95, cap: 'round' });
          g.circle(rx, ry, 5).fill({ color: 0xe0f2fe, alpha: 0.95 });
          break;
        }

        case 'laser_pierce': {
          // Cyber-Hunter Laser Pierce hyper-beam from start to head
          g.moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0x22e6ff, width: 14, alpha: 0.55, cap: 'round' })
            .moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0x7dd3fc, width: 7, alpha: 0.85, cap: 'round' })
            .moveTo(p.startX, p.startY)
            .lineTo(rx, ry)
            .stroke({ color: 0xffffff, width: 2.8, alpha: 1, cap: 'round' });
          g.circle(rx, ry, 10).fill({ color: 0x22e6ff, alpha: 0.8 });
          break;
        }

        case 'lob_bomb':
        case 'cluster_bomblet':
        case 'shock_mine_throw': {
          const t = p.flightDuration > 0 ? Math.min(1, p.elapsed / p.flightDuration) : 0.5;
          const arcH = p.kind === 'cluster_bomblet' ? 48 : p.kind === 'shock_mine_throw' ? 42 : 68;
          const heightOffset = Math.sin(t * Math.PI) * arcH;
          const projColor = p.kind === 'shock_mine_throw' ? 0x22e6ff : 0xff7b29;
          const coreColor = p.kind === 'shock_mine_throw' ? 0xe0f2fe : 0xfde047;

          // Ground shadow underneath lobbed projectile
          sg.ellipse(rx, ry + 2, 10, 5).fill({ color: 0x04070d, alpha: 0.5 });

          // Elevated projectile orb/canister
          const py = ry - heightOffset;
          g.circle(rx, py, p.kind === 'cluster_bomblet' ? 9 : 12).fill({
            color: projColor,
            alpha: 0.45,
          });
          g.circle(rx, py, p.kind === 'cluster_bomblet' ? 5.5 : 7.5).fill({
            color: coreColor,
            alpha: 0.95,
          });
          break;
        }

        case 'medic_bolt': {
          const tx = rx - Math.cos(p.angle) * 28;
          const ty = ry - Math.sin(p.angle) * 28;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0x22f59a, width: 6, alpha: 0.75, cap: 'round' });
          g.circle(rx, ry, 6.5).fill({ color: 0x86efac, alpha: 0.95 });
          break;
        }

        case 'jester_shot': {
          const tx = rx - Math.cos(p.angle) * 24;
          const ty = ry - Math.sin(p.angle) * 24;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0xff2ebd, width: 5, alpha: 0.8, cap: 'round' });
          g.circle(rx, ry, 6).fill({ color: 0xfbcfe8, alpha: 0.95 });
          break;
        }

        case 'dagger_dash': {
          const tx = rx - Math.cos(p.angle) * 34;
          const ty = ry - Math.sin(p.angle) * 34;
          g.moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0xc084fc, width: 8, alpha: 0.7, cap: 'round' })
            .moveTo(tx, ty)
            .lineTo(rx, ry)
            .stroke({ color: 0xf472b6, width: 3.2, alpha: 0.95, cap: 'round' });
          break;
        }

        case 'dagger_slash': {
          // Intersecting twin magenta-violet X-cross crescent slashes + venom sparks
          const r = Math.max(28, p.radius || 38);
          const arcSpan = 1.65;
          g.arc(rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5).stroke({
            color: 0xc084fc,
            width: 7.5,
            alpha: 0.88,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.78, p.angle - arcSpan * 0.45, p.angle + arcSpan * 0.45).stroke({
            color: 0xf472b6,
            width: 4,
            alpha: 0.92,
            cap: 'round',
          });
          const cx = rx + Math.cos(p.angle) * (r * 0.55);
          const cy = ry + Math.sin(p.angle) * (r * 0.55);
          g.moveTo(cx - Math.cos(p.angle + 0.75) * 16, cy - Math.sin(p.angle + 0.75) * 16)
            .lineTo(cx + Math.cos(p.angle + 0.75) * 16, cy + Math.sin(p.angle + 0.75) * 16)
            .moveTo(cx - Math.cos(p.angle - 0.75) * 16, cy - Math.sin(p.angle - 0.75) * 16)
            .lineTo(cx + Math.cos(p.angle - 0.75) * 16, cy + Math.sin(p.angle - 0.75) * 16)
            .stroke({ color: 0xffffff, width: 2.2, alpha: 0.9, cap: 'round' });
          g.circle(cx, cy, 5).fill({ color: 0x4ade80, alpha: 0.8 });
          break;
        }

        case 'jester_slash': {
          // Flamboyant wide neon pink-cyan crescent slash sweep
          const r = Math.max(30, p.radius || 46);
          const arcSpan = 1.95;
          g.arc(rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5).stroke({
            color: 0xff2ebd,
            width: 8.5,
            alpha: 0.9,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.76, p.angle - arcSpan * 0.42, p.angle + arcSpan * 0.42).stroke({
            color: 0x22e6ff,
            width: 4,
            alpha: 0.88,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.92, p.angle - arcSpan * 0.34, p.angle + arcSpan * 0.34).stroke({
            color: 0xffffff,
            width: 2.2,
            alpha: 0.9,
            cap: 'round',
          });
          break;
        }

        case 'venom_shuriken': {
          // Spinning purple/green neon 4-point venom shuriken star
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
          // Cyber-Brawler neon-orange fist-impact shockwave & radial punch sparks
          const arcSpan = 1.25;
          const r = Math.max(24, p.radius || 34);
          g.arc(rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5).stroke({
            color: 0xff7b29,
            width: 8,
            alpha: 0.9,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.75, p.angle - arcSpan * 0.4, p.angle + arcSpan * 0.4).stroke({
            color: 0xffd166,
            width: 3.5,
            alpha: 0.9,
            cap: 'round',
          });
          for (let k = -1; k <= 1; k++) {
            const sa = p.angle + k * 0.35;
            g.moveTo(rx + Math.cos(sa) * (r * 0.45), ry + Math.sin(sa) * (r * 0.45))
              .lineTo(rx + Math.cos(sa) * (r + 12), ry + Math.sin(sa) * (r + 12))
              .stroke({ color: 0xfde047, width: 2.2, alpha: 0.85, cap: 'round' });
          }
          break;
        }

        case 'cleave_arc': {
          // Defender Mech thick golden-cyan hammer cleave trail
          const arcSpan = 1.75;
          const r = Math.max(28, p.radius || 38);
          g.arc(rx, ry, r, p.angle - arcSpan * 0.5, p.angle + arcSpan * 0.5).stroke({
            color: 0xfbbf24,
            width: 9,
            alpha: 0.9,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.75, p.angle - arcSpan * 0.42, p.angle + arcSpan * 0.42).stroke({
            color: 0x38bdf8,
            width: 4.5,
            alpha: 0.85,
            cap: 'round',
          });
          g.arc(rx, ry, r * 0.88, p.angle - arcSpan * 0.35, p.angle + arcSpan * 0.35).stroke({
            color: 0xffffff,
            width: 2.2,
            alpha: 0.85,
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

    for (let i = 0; i < particles.length; i++) {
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

    for (let i = this.transientEffects.length - 1; i >= 0; i--) {
      const fx = this.transientEffects[i];
      fx.elapsed += dt;
      if (fx.elapsed >= fx.duration) {
        this.transientEffects.splice(i, 1);
        continue;
      }
      const t = fx.elapsed / fx.duration;
      const inv = 1 - t;
      const r = fx.maxRadius * (0.2 + 0.8 * (1 - (1 - t) * (1 - t)));

      if (fx.kind === 'slam' || fx.kind === 'burst') {
        g.circle(fx.x, fx.y, r).fill({ color: fx.color, alpha: 0.22 * inv });
        g.circle(fx.x, fx.y, r).stroke({ color: fx.color, width: 4 * inv + 1, alpha: 0.9 * inv });
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4 + t * 0.4;
          g.moveTo(fx.x + Math.cos(a) * r * 0.6, fx.y + Math.sin(a) * r * 0.6)
            .lineTo(fx.x + Math.cos(a) * (r + 10), fx.y + Math.sin(a) * (r + 10))
            .stroke({ color: 0xffffff, width: 2, alpha: 0.75 * inv });
        }
      } else if (fx.kind === 'flash') {
        g.circle(fx.x, fx.y, r)
          .stroke({ color: fx.color, width: 3, alpha: 0.95 * inv })
          .circle(fx.x, fx.y, r * 0.55)
          .fill({ color: 0xe0f2fe, alpha: 0.4 * inv });
      } else if (fx.kind === 'slash') {
        g.moveTo(fx.x - r, fx.y - r * 0.5)
          .lineTo(fx.x + r, fx.y + r * 0.5)
          .moveTo(fx.x - r, fx.y + r * 0.5)
          .lineTo(fx.x + r, fx.y - r * 0.5)
          .stroke({ color: fx.color, width: 4 * inv + 1, alpha: 0.95 * inv, cap: 'round' });
      } else {
        g.circle(fx.x, fx.y, r).stroke({ color: fx.color, width: 2.5, alpha: 0.85 * inv });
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
      const scalePop = t < 0.16 ? 0.75 + (t / 0.16) * 0.45 : 1.2 - t * 0.25;
      const alpha = t > 0.65 ? Math.max(0, 1 - (t - 0.65) / 0.35) : 1;

      txt.visible = true;
      txt.text = p.text;
      txt.style.fill = p.colorHex;
      txt.style.fontSize = p.kind === 'crit' ? 18 : p.kind === 'core' ? 15 : 14;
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
    this.transientEffects = [];
    this.groundZonesGfx.clear();
    this.shadowGfx.clear();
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
    this.transientEffects = [];
    for (const t of this.popupTexts.values()) t.destroy();
    for (const t of this.textPool) t.destroy();
    this.popupTexts.clear();
    this.textPool = [];
    this.groundContainer.destroy({ children: true });
    this.additiveContainer.destroy({ children: true });
    this.popupContainer.destroy({ children: true });
  }
}
