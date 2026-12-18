import { Container, Graphics } from 'pixi.js';
import { CLASSES } from '../data/classes';
import { GRID_HEIGHT, GRID_WIDTH, TILE_SIZE, WORLD_HEIGHT, WORLD_WIDTH } from '../data/maps';
import type { BrawlerState, InputState, TileType } from '../types';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function strokeArc(
  g: Graphics,
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
  style: { color: number; width: number; alpha: number; cap?: 'butt' | 'round' | 'square' }
): void {
  g.moveTo(cx + Math.cos(start) * r, cy + Math.sin(start) * r)
    .arc(cx, cy, r, start, end)
    .stroke(style);
}

export class AimIndicator {
  public readonly container = new Container();
  private readonly gfx = new Graphics();

  constructor() {
    this.container.label = 'AimIndicatorLayer';
    this.gfx.blendMode = 'add';
    this.container.addChild(this.gfx);
  }

  public update(
    player: BrawlerState | null,
    alpha: number,
    input: InputState | undefined,
    grid: TileType[][],
    elapsed: number
  ): void {
    this.gfx.clear();
    if (!player || !player.alive) {
      this.container.visible = false;
      return;
    }

    const isAiming = input ? input.isAiming : false;
    if (!isAiming) {
      this.container.visible = false;
      return;
    }

    this.container.visible = true;
    const jumpDistSq = (player.x - player.prevX) ** 2 + (player.y - player.prevY) ** 2;
    const useLerp = jumpDistSq < (TILE_SIZE * 5) ** 2;
    const px = useLerp ? lerp(player.prevX, player.x, alpha) : player.x;
    const py = useLerp ? lerp(player.prevY, player.y, alpha) : player.y;

    const angle = input ? input.aimAngle : player.aimAngle;
    const def = CLASSES[player.classId];
    const maxRangePx = def.rangeTiles * TILE_SIZE;
    const superActive = Boolean(input?.superPressed && player.superCharge >= 1);

    // Subtle Flash range cue (3.8 tiles) when Flash is off cooldown
    if (player.flashCooldown <= 0) {
      this.drawFlashCue(px, py, angle, input, elapsed);
    }

    switch (player.classId) {
      case 'brawler':
        this.drawBrawlerCone(px, py, angle, maxRangePx, def.coneAngleDeg ?? 85, superActive, elapsed);
        break;
      case 'mech':
        this.drawMechCleave(px, py, angle, maxRangePx, def.coneAngleDeg ?? 110, superActive, elapsed);
        break;
      case 'medic':
        this.drawMedicLine(px, py, angle, maxRangePx, superActive, elapsed);
        break;
      case 'assassin':
        this.drawAssassinAim(px, py, angle, player.ammo, player.maxAmmo, superActive, elapsed);
        break;
      case 'hunter': {
        const scoped = player.gadgetId === 'hunter_scope' && player.gadget.active;
        this.drawHunterLaser(
          px,
          py,
          angle,
          superActive ? 11.0 * TILE_SIZE : scoped ? maxRangePx * 1.25 : maxRangePx,
          grid,
          superActive || scoped,
          elapsed
        );
        break;
      }
      case 'hazard': {
        const targetDist = this.resolveTargetDistance(input, maxRangePx, 0.85);
        const radius = (def.aoeRadiusTiles ?? 2.0) * TILE_SIZE;
        this.drawHazardLob(px, py, angle, targetDist, radius, elapsed);
        break;
      }
      case 'jester':
        this.drawJesterAim(px, py, angle, player.jesterMode ?? 'shotgun', grid, elapsed);
        break;
      case 'glitcher': {
        const targetDist = this.resolveTargetDistance(input, maxRangePx, 0.85);
        const zoneRadius = superActive ? (def.aoeRadiusTiles ?? 4.0) * TILE_SIZE : TILE_SIZE * 1.9;
        this.drawGlitcherMine(px, py, angle, targetDist, zoneRadius, superActive, elapsed);
        break;
      }
    }
  }

  private resolveTargetDistance(
    input: InputState | undefined,
    maxRangePx: number,
    defaultFrac: number
  ): number {
    if (!input) return maxRangePx * defaultFrac;
    const mag = Math.hypot(input.aimX, input.aimY);
    // Support both normalized stick input (0..1) and world-space delta (pixels)
    if (mag > 1.25) {
      return Math.max(TILE_SIZE * 1.1, Math.min(maxRangePx, mag));
    }
    if (mag > 0.05) {
      return Math.max(TILE_SIZE * 1.1, maxRangePx * Math.min(1, mag));
    }
    return maxRangePx * defaultFrac;
  }

  private drawFlashCue(
    px: number,
    py: number,
    aimAngle: number,
    input: InputState | undefined,
    elapsed: number
  ): void {
    const flashDist = 3.8 * TILE_SIZE;
    const moveMag = input ? Math.hypot(input.moveX, input.moveY) : 0;
    const flashAngle = moveMag > 0.15 && input ? Math.atan2(input.moveY, input.moveX) : aimAngle;

    const g = this.gfx;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5);

    // Subtle dashed arc around the player at 3.5-tile Flash radius
    const segments = 16;
    const arcSpan = Math.PI * 0.55;
    for (let i = 0; i < segments; i += 2) {
      const a0 = flashAngle - arcSpan * 0.5 + (i / segments) * arcSpan;
      const a1 = flashAngle - arcSpan * 0.5 + ((i + 1) / segments) * arcSpan;
      g.moveTo(px + Math.cos(a0) * flashDist, py + Math.sin(a0) * flashDist)
        .lineTo(px + Math.cos(a1) * flashDist, py + Math.sin(a1) * flashDist)
        .stroke({ color: 0x22e6ff, width: 1.5, alpha: 0.2 + pulse * 0.12 });
    }

    // Small cyan blink chevron at Flash landing distance
    const fx = Math.max(20, Math.min(WORLD_WIDTH - 20, px + Math.cos(flashAngle) * flashDist));
    const fy = Math.max(20, Math.min(WORLD_HEIGHT - 20, py + Math.sin(flashAngle) * flashDist));
    g.circle(fx, fy, 4).stroke({ color: 0x22e6ff, width: 1.4, alpha: 0.35 + pulse * 0.2 });
  }

  private drawBrawlerCone(
    px: number,
    py: number,
    angle: number,
    rangePx: number,
    coneDeg: number,
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;
    const half = ((coneDeg * Math.PI) / 180) * 0.5;
    const start = angle - half;
    const end = angle + half;

    if (superActive) {
      const r = 3.2 * TILE_SIZE;
      g.circle(px, py, r)
        .fill({ color: 0xff7b29, alpha: 0.14 })
        .circle(px, py, r)
        .stroke({ color: 0xffd166, width: 2.5, alpha: 0.85 });
      return;
    }

    // Wide orange melee cone
    g.moveTo(px, py)
      .arc(px, py, rangePx, start, end)
      .lineTo(px, py)
      .closePath()
      .fill({ color: 0xff7b29, alpha: 0.16 });

    g.moveTo(px, py)
      .arc(px, py, rangePx, start, end)
      .lineTo(px, py)
      .stroke({ color: 0xff9f43, width: 2.4, alpha: 0.85 });

    // Inner sweep lines & forward punch arrow
    strokeArc(g, px, py, rangePx * 0.62, start + 0.08, end - 0.08, {
      color: 0xffd166,
      width: 1.4,
      alpha: 0.45,
    });

    const arrowPulse = 0.88 + 0.08 * Math.sin(elapsed * 8);
    const tipX = px + Math.cos(angle) * rangePx * arrowPulse;
    const tipY = py + Math.sin(angle) * rangePx * arrowPulse;
    this.drawArrowHead(px, py, tipX, tipY, 13, 0xffd166, 2.6, 0.9);
  }

  private drawMechCleave(
    px: number,
    py: number,
    angle: number,
    rangePx: number,
    coneDeg: number,
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;
    if (superActive) {
      const r = 4.0 * TILE_SIZE;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6);
      g.circle(px, py, r)
        .fill({ color: 0xfbbf24, alpha: 0.14 })
        .circle(px, py, r)
        .stroke({ color: 0xfde047, width: 2.6, alpha: 0.75 + pulse * 0.2 });
      return;
    }

    const half = ((coneDeg * Math.PI) / 180) * 0.5;
    const start = angle - half;
    const end = angle + half;

    // Golden frontal cleave arc
    g.moveTo(px, py)
      .arc(px, py, rangePx, start, end)
      .lineTo(px, py)
      .closePath()
      .fill({ color: 0xfbbf24, alpha: 0.2 });

    strokeArc(g, px, py, rangePx, start, end, { color: 0xfde047, width: 3.5, alpha: 0.92 });
    g.moveTo(px, py)
      .lineTo(px + Math.cos(start) * rangePx, py + Math.sin(start) * rangePx)
      .moveTo(px, py)
      .lineTo(px + Math.cos(end) * rangePx, py + Math.sin(end) * rangePx)
      .stroke({ color: 0xfbbf24, width: 2, alpha: 0.75 });

    // Radial cleave ribs
    for (let rFrac of [0.45, 0.75]) {
      strokeArc(g, px, py, rangePx * rFrac, start + 0.12, end - 0.12, {
        color: 0xfef08a,
        width: 1.4,
        alpha: 0.45,
      });
    }
  }

  private drawMedicLine(
    px: number,
    py: number,
    angle: number,
    rangePx: number,
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;
    const ex = px + Math.cos(angle) * rangePx;
    const ey = py + Math.sin(angle) * rangePx;

    if (superActive) {
      const r = 3.5 * TILE_SIZE;
      g.circle(px, py, r)
        .fill({ color: 0x22f59a, alpha: 0.12 })
        .circle(px, py, r)
        .stroke({ color: 0x22f59a, width: 2.4, alpha: 0.85 });
      return;
    }

    // Bright emerald green targeting corridor + center laser + reticle
    const nx = -Math.sin(angle) * 10;
    const ny = Math.cos(angle) * 10;
    g.poly([px + nx, py + ny, ex + nx, ey + ny, ex - nx, ey - ny, px - nx, py - ny]).fill({
      color: 0x22f59a,
      alpha: 0.14,
    });

    g.moveTo(px, py).lineTo(ex, ey).stroke({ color: 0x22f59a, width: 2.5, alpha: 0.9 });

    // Emerald bio-reticle at tip
    const pulse = 1 + Math.sin(elapsed * 7) * 0.1;
    const r = 13 * pulse;
    g.circle(ex, ey, r).stroke({ color: 0x22f59a, width: 2, alpha: 0.9 });
    g.moveTo(ex - r - 4, ey)
      .lineTo(ex + r + 4, ey)
      .moveTo(ex, ey - r - 4)
      .lineTo(ex, ey + r + 4)
      .stroke({ color: 0x86efac, width: 1.5, alpha: 0.85 });
  }

  private drawAssassinAim(
    px: number,
    py: number,
    angle: number,
    ammo: number,
    maxAmmo: number,
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;

    if (superActive) {
      // Shadow Smoke Nova preview (smoke ring + 8 shuriken trajectories)
      const r = 4.2 * TILE_SIZE;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 8);
      g.circle(px, py, r * 0.6)
        .fill({ color: 0xc084fc, alpha: 0.14 })
        .circle(px, py, r * 0.6)
        .stroke({ color: 0xf472b6, width: 2.2, alpha: 0.75 + pulse * 0.2 });
      for (let k = 0; k < 8; k++) {
        const a = angle + (k * Math.PI) / 4;
        g.moveTo(px + Math.cos(a) * 18, py + Math.sin(a) * 18)
          .lineTo(px + Math.cos(a) * r, py + Math.sin(a) * r)
          .stroke({ color: 0x4ade80, width: 1.8, alpha: 0.65 });
      }
      return;
    }

    const ammoSlot = Math.floor(ammo);
    const isDashShot = ammoSlot >= maxAmmo || ammoSlot <= 1;

    if (isDashShot) {
      const rangePx = 3.0 * TILE_SIZE;
      const ex = px + Math.cos(angle) * rangePx;
      const ey = py + Math.sin(angle) * rangePx;
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      const halfW = 14;

      // Purple/magenta directional dash corridor & chevron arrow
      g.poly([
        px + nx * halfW,
        py + ny * halfW,
        ex + nx * halfW * 0.55,
        ey + ny * halfW * 0.55,
        ex - nx * halfW * 0.55,
        ey - ny * halfW * 0.55,
        px - nx * halfW,
        py - ny * halfW,
      ]).fill({ color: 0xc084fc, alpha: 0.2 });

      this.drawArrowHead(px, py, ex, ey, 18, 0xf472b6, 3, 0.95);

      const t = (elapsed * 2.2) % 1;
      const cx = lerp(px, ex, t);
      const cy = lerp(py, ey, t);
      const backX = Math.cos(angle) * 12;
      const backY = Math.sin(angle) * 12;
      g.moveTo(cx - backX + nx * 10, cy - backY + ny * 10)
        .lineTo(cx, cy)
        .lineTo(cx - backX - nx * 10, cy - backY - ny * 10)
        .stroke({ color: 0xe879f9, width: 2, alpha: 1 - t });
    } else {
      // Middle shots: 2.6-tile 100° dual-dagger melee slash arc
      const rangePx = 2.6 * TILE_SIZE;
      const half = ((100 * Math.PI) / 180) * 0.5;
      const start = angle - half;
      const end = angle + half;

      g.moveTo(px, py)
        .arc(px, py, rangePx, start, end)
        .lineTo(px, py)
        .closePath()
        .fill({ color: 0xc084fc, alpha: 0.22 });

      strokeArc(g, px, py, rangePx, start, end, { color: 0xf472b6, width: 3, alpha: 0.95 });
      strokeArc(g, px, py, rangePx * 0.72, start + 0.1, end - 0.1, {
        color: 0xe879f9,
        width: 1.8,
        alpha: 0.7,
      });
      g.moveTo(px, py)
        .lineTo(px + Math.cos(start) * rangePx, py + Math.sin(start) * rangePx)
        .moveTo(px, py)
        .lineTo(px + Math.cos(end) * rangePx, py + Math.sin(end) * rangePx)
        .stroke({ color: 0xc084fc, width: 2, alpha: 0.8 });
    }
  }

  private drawHunterLaser(
    px: number,
    py: number,
    angle: number,
    rangePx: number,
    grid: TileType[][],
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;
    // Raycast against solid tiles unless Laser Pierce Super is primed
    const hitDist = superActive ? rangePx : this.raycastSolidTile(px, py, angle, rangePx, grid);
    const ex = px + Math.cos(angle) * hitDist;
    const ey = py + Math.sin(angle) * hitDist;

    // Soft additive laser glow + crisp thin cyan sniper laser sight
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 12);
    g.moveTo(px, py).lineTo(ex, ey).stroke({
      color: 0x22e6ff,
      width: superActive ? 9 : 5,
      alpha: 0.22 + pulse * 0.1,
    });
    g.moveTo(px, py).lineTo(ex, ey).stroke({
      color: 0x22e6ff,
      width: superActive ? 4.5 : 2.2,
      alpha: 0.94,
    });
    g.moveTo(px, py).lineTo(ex, ey).stroke({
      color: 0xe0f2fe,
      width: 1.1,
      alpha: 0.94,
    });

    // Sniper crosshair reticle at impact/max range
    const spin = elapsed * 2.5;
    const r = superActive ? 16 : 12;
    g.circle(ex, ey, r).stroke({ color: 0x22e6ff, width: 1.8, alpha: 0.92 });
    g.circle(ex, ey, 3).fill({ color: 0xe0f2fe, alpha: 0.95 });
    for (let i = 0; i < 4; i++) {
      const a = spin + (i * Math.PI) / 2;
      g.moveTo(ex + Math.cos(a) * (r - 4), ey + Math.sin(a) * (r - 4))
        .lineTo(ex + Math.cos(a) * (r + 5), ey + Math.sin(a) * (r + 5))
        .stroke({ color: 0x22e6ff, width: 1.8, alpha: 0.9 });
    }
  }

  private drawHazardLob(
    px: number,
    py: number,
    angle: number,
    distPx: number,
    blastRadius: number,
    elapsed: number
  ): void {
    const g = this.gfx;
    const tx = Math.max(16, Math.min(WORLD_WIDTH - 16, px + Math.cos(angle) * distPx));
    const ty = Math.max(16, Math.min(WORLD_HEIGHT - 16, py + Math.sin(angle) * distPx));

    // Parabolic trajectory arc from player to blast center
    const steps = 18;
    const arcHeight = Math.min(95, 34 + distPx * 0.22);
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const x0 = lerp(px, tx, t0);
      const y0 = lerp(py, ty, t0) - Math.sin(t0 * Math.PI) * arcHeight;
      const x1 = lerp(px, tx, t1);
      const y1 = lerp(py, ty, t1) - Math.sin(t1 * Math.PI) * arcHeight;
      g.moveTo(x0, y0).lineTo(x1, y1).stroke({
        color: i % 2 === 0 ? 0xff7b29 : 0xfde047,
        width: 2.5,
        alpha: 0.85,
      });
    }

    // Ground blast ring with spiky hazard perimeter
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 9);
    g.circle(tx, ty, blastRadius)
      .fill({ color: 0xff7b29, alpha: 0.14 + pulse * 0.06 })
      .circle(tx, ty, blastRadius)
      .stroke({ color: 0xf59e0b, width: 2.4, alpha: 0.9 });

    const spikes = 12;
    for (let i = 0; i < spikes; i++) {
      const a = elapsed * 1.4 + (i * Math.PI * 2) / spikes;
      const ix = tx + Math.cos(a) * (blastRadius - 4);
      const iy = ty + Math.sin(a) * (blastRadius - 4);
      const ox = tx + Math.cos(a) * (blastRadius + 6);
      const oy = ty + Math.sin(a) * (blastRadius + 6);
      g.moveTo(ix, iy).lineTo(ox, oy).stroke({ color: 0xfde047, width: 1.8, alpha: 0.85 });
    }
    g.circle(tx, ty, 5).fill({ color: 0xff7b29, alpha: 0.9 });
  }

  private drawJesterAim(
    px: number,
    py: number,
    angle: number,
    mode: 'shotgun' | 'gun' | 'slash',
    grid: TileType[][],
    elapsed: number
  ): void {
    const g = this.gfx;

    if (mode === 'shotgun') {
      // Wide 5.0-tile pink shotgun spread cone with close-range intensity gradient
      const rangePx = 5.0 * TILE_SIZE;
      const spread = 0.4;
      const start = angle - spread;
      const end = angle + spread;

      // Outer cone + mid + close-range high-intensity burst band
      g.moveTo(px, py)
        .arc(px, py, rangePx, start, end)
        .lineTo(px, py)
        .closePath()
        .fill({ color: 0xff2ebd, alpha: 0.1 });
      g.moveTo(px, py)
        .arc(px, py, rangePx * 0.68, start, end)
        .lineTo(px, py)
        .closePath()
        .fill({ color: 0xff2ebd, alpha: 0.14 });
      g.moveTo(px, py)
        .arc(px, py, rangePx * 0.42, start, end)
        .lineTo(px, py)
        .closePath()
        .fill({ color: 0xf472b6, alpha: 0.22 });

      g.moveTo(px, py)
        .arc(px, py, rangePx, start, end)
        .lineTo(px, py)
        .stroke({ color: 0xff2ebd, width: 2.2, alpha: 0.88 });

      const pulse = 0.94 + Math.sin(elapsed * 9) * 0.04;
      for (let i = -2; i <= 2; i++) {
        const a = angle + (i / 2) * (spread * 0.84);
        const ex = px + Math.cos(a) * rangePx * pulse;
        const ey = py + Math.sin(a) * rangePx * pulse;
        g.moveTo(px, py).lineTo(ex, ey).stroke({ color: 0xf472b6, width: 1.4, alpha: 0.65 });
      }
    } else if (mode === 'gun') {
      // Crisp narrow 7.2-tile collimated laser beam line + target reticle
      const maxRangePx = 7.2 * TILE_SIZE;
      const hitDist = this.raycastSolidTile(px, py, angle, maxRangePx, grid);
      const ex = px + Math.cos(angle) * hitDist;
      const ey = py + Math.sin(angle) * hitDist;

      g.moveTo(px, py).lineTo(ex, ey).stroke({ color: 0xff2ebd, width: 2.8, alpha: 0.92 });
      g.moveTo(px, py).lineTo(ex, ey).stroke({ color: 0xfbcfe8, width: 1.1, alpha: 0.92 });

      const r = 11 + Math.sin(elapsed * 7) * 1.2;
      g.circle(ex, ey, r).stroke({ color: 0xff2ebd, width: 2, alpha: 0.9 });
      g.circle(ex, ey, 3.2).fill({ color: 0xfbcfe8, alpha: 0.95 });
    } else {
      // Wide 3.2-tile 105° pink-magenta melee cleave arc
      const rangePx = 3.2 * TILE_SIZE;
      const half = ((105 * Math.PI) / 180) * 0.5;
      const start = angle - half;
      const end = angle + half;

      g.moveTo(px, py)
        .arc(px, py, rangePx, start, end)
        .lineTo(px, py)
        .closePath()
        .fill({ color: 0xff2ebd, alpha: 0.22 });

      strokeArc(g, px, py, rangePx, start, end, { color: 0xff2ebd, width: 3.4, alpha: 0.95 });
      strokeArc(g, px, py, rangePx * 0.72, start + 0.1, end - 0.1, {
        color: 0xa855f7,
        width: 1.8,
        alpha: 0.7,
      });
      g.moveTo(px, py)
        .lineTo(px + Math.cos(start) * rangePx, py + Math.sin(start) * rangePx)
        .moveTo(px, py)
        .lineTo(px + Math.cos(end) * rangePx, py + Math.sin(end) * rangePx)
        .stroke({ color: 0xf472b6, width: 2, alpha: 0.85 });
    }
  }

  private drawGlitcherMine(
    px: number,
    py: number,
    angle: number,
    distPx: number,
    zoneRadius: number,
    superActive: boolean,
    elapsed: number
  ): void {
    const g = this.gfx;
    const tx = Math.max(16, Math.min(WORLD_WIDTH - 16, px + Math.cos(angle) * distPx));
    const ty = Math.max(16, Math.min(WORLD_HEIGHT - 16, py + Math.sin(angle) * distPx));

    const lineColor = superActive ? 0xa855f7 : 0x22e6ff;
    g.moveTo(px, py).lineTo(tx, ty).stroke({ color: lineColor, width: 2.2, alpha: 0.8 });

    // Electric landing ring
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 10);
    g.circle(tx, ty, zoneRadius)
      .fill({ color: lineColor, alpha: 0.14 + pulse * 0.06 })
      .circle(tx, ty, zoneRadius)
      .stroke({ color: lineColor, width: 2.4, alpha: 0.9 })
      .circle(tx, ty, zoneRadius * 0.68)
      .stroke({ color: 0x38bdf8, width: 1.2, alpha: 0.55 });

    // Crackling electric ticks around perimeter
    for (let i = 0; i < 8; i++) {
      const a = elapsed * 3 + (i * Math.PI) / 4;
      const r0 = zoneRadius - 4;
      const r1 = zoneRadius + 7;
      g.moveTo(tx + Math.cos(a) * r0, ty + Math.sin(a) * r0)
        .lineTo(tx + Math.cos(a + 0.08) * r1, ty + Math.sin(a + 0.08) * r1)
        .stroke({ color: 0x7dd3fc, width: 1.6, alpha: 0.85 });
    }
  }

  private drawArrowHead(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    headSize: number,
    color: number,
    width: number,
    alpha: number
  ): void {
    const g = this.gfx;
    const a = Math.atan2(y1 - y0, x1 - x0);
    g.moveTo(x0, y0).lineTo(x1, y1).stroke({ color, width, alpha, cap: 'round' });
    g.moveTo(x1 - Math.cos(a - 0.52) * headSize, y1 - Math.sin(a - 0.52) * headSize)
      .lineTo(x1, y1)
      .lineTo(x1 - Math.cos(a + 0.52) * headSize, y1 - Math.sin(a + 0.52) * headSize)
      .stroke({ color, width, alpha, cap: 'round' });
  }

  private raycastSolidTile(
    px: number,
    py: number,
    angle: number,
    maxDist: number,
    grid: TileType[][]
  ): number {
    const step = 8;
    const dx = Math.cos(angle) * step;
    const dy = Math.sin(angle) * step;
    let d = 0;
    let cx = px;
    let cy = py;
    while (d < maxDist) {
      d += step;
      cx += dx;
      cy += dy;
      const col = Math.floor(cx / TILE_SIZE);
      const row = Math.floor(cy / TILE_SIZE);
      if (col < 0 || col >= GRID_WIDTH || row < 0 || row >= GRID_HEIGHT) {
        return d;
      }
      const tile = grid[row]?.[col];
      if (tile === 1 || tile === 2) {
        return d;
      }
    }
    return maxDist;
  }

  public destroy(): void {
    this.gfx.destroy();
    this.container.destroy({ children: true });
  }
}
