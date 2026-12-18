import { Container, Graphics, Text } from 'pixi.js';
import { TILE_SIZE } from '../data/maps';
import type { GraphicsQuality, SimulationSnapshot } from '../types';

export type PoolMetric = number | { active: number; capacity?: number };
export type PoolCountsInput =
  | Record<string, PoolMetric>
  | {
      projectiles?: PoolMetric;
      zones?: PoolMetric;
      particles?: PoolMetric;
      popups?: PoolMetric;
    };

function formatPoolMetric(m: PoolMetric | undefined, fallback: number): string {
  if (m === undefined) return String(fallback);
  if (typeof m === 'number') return String(m);
  return m.capacity !== undefined ? `${m.active}/${m.capacity}` : String(m.active);
}

const HITBOX_RADIUS = 0.4 * TILE_SIZE; // 0.8-tile diameter = 38.4px -> radius = 19.2px

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class DebugOverlay {
  public readonly worldContainer = new Container();
  public readonly screenContainer = new Container();

  private readonly worldGfx = new Graphics();
  private readonly hudBg = new Graphics();
  private readonly hudText: Text;
  private readonly labelPool = new Map<string, Text>();

  private _visible = false;
  private emaFps = 60;
  private quality: GraphicsQuality = 'high';

  constructor() {
    this.worldContainer.label = 'DebugWorldOverlay';
    this.screenContainer.label = 'DebugScreenOverlay';
    this.worldContainer.visible = false;
    this.screenContainer.visible = false;

    this.worldContainer.addChild(this.worldGfx);

    this.hudBg.roundRect(10, 10, 260, 106, 8).fill({ color: 0x050912, alpha: 0.82 }).stroke({
      color: 0x22e6ff,
      width: 1,
      alpha: 0.5,
    });
    this.hudText = new Text({
      text: 'FPS: 60',
      style: {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: 11,
        fill: '#9efcff',
        lineHeight: 15,
      },
    });
    this.hudText.position.set(18, 16);
    this.screenContainer.addChild(this.hudBg, this.hudText);
  }

  public get visible(): boolean {
    return this._visible;
  }

  public setVisible(v: boolean): void {
    this._visible = v;
    this.worldContainer.visible = v;
    this.screenContainer.visible = v;
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
  }

  public toggle(): boolean {
    this.setVisible(!this._visible);
    return this._visible;
  }

  public update(
    snapshot: SimulationSnapshot,
    alpha: number,
    dtSec: number,
    poolCounts?: PoolCountsInput
  ): void {
    if (dtSec > 0.0001 && dtSec < 0.5) {
      const instFps = 1 / dtSec;
      this.emaFps = this.emaFps * 0.9 + instFps * 0.1;
    }

    if (!this._visible) return;

    const g = this.worldGfx;
    g.clear();

    const activeLabels = new Set<string>();
    const brawlers = snapshot.brawlers;

    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive) continue;

      const jumpDistSq = (b.x - b.prevX) ** 2 + (b.y - b.prevY) ** 2;
      const useLerp = jumpDistSq < (TILE_SIZE * 5) ** 2;
      const rx = useLerp ? lerp(b.prevX, b.x, alpha) : b.x;
      const ry = useLerp ? lerp(b.prevY, b.y, alpha) : b.y;
      const r = b.radius ?? HITBOX_RADIUS;

      const color = b.stunTimer > 0 ? 0xfde047 : b.team === 'blue' ? 0x22e6ff : 0xff3b5c;

      // 0.8-tile circular hitbox + facing ray
      g.circle(rx, ry, r).stroke({ color, width: 1.6, alpha: 0.9 });
      g.moveTo(rx, ry)
        .lineTo(rx + Math.cos(b.aimAngle) * (r + 12), ry + Math.sin(b.aimAngle) * (r + 12))
        .stroke({ color: 0xffffff, width: 1.2, alpha: 0.8 });

      // EasyStarJS pathfinding lines & AI behavior tree label
      if (b.aiDebug) {
        const dbg = b.aiDebug;
        if (dbg.path && dbg.path.length > 0) {
          g.moveTo(rx, ry);
          for (let p = 0; p < dbg.path.length; p++) {
            const pt = dbg.path[p];
            g.lineTo(pt.x, pt.y);
          }
          g.stroke({ color: b.team === 'blue' ? 0x38bdf8 : 0xfb7185, width: 1.5, alpha: 0.75 });

          for (let p = 0; p < dbg.path.length; p++) {
            const pt = dbg.path[p];
            g.circle(pt.x, pt.y, 2.8).fill({ color: 0xfde047, alpha: 0.85 });
          }
        }

        if (dbg.targetPos) {
          g.circle(dbg.targetPos.x, dbg.targetPos.y, 6).stroke({
            color: 0xa3e635,
            width: 1.5,
            alpha: 0.9,
          });
        }

        activeLabels.add(b.id);
        let lbl = this.labelPool.get(b.id);
        if (!lbl) {
          lbl = new Text({
            text: '',
            style: {
              fontFamily: 'ui-monospace, Consolas, monospace',
              fontSize: 10,
              fill: '#e2e8f0',
              stroke: { color: '#020617', width: 3 },
            },
            anchor: { x: 0.5, y: 0 },
          });
          this.labelPool.set(b.id, lbl);
          this.worldContainer.addChild(lbl);
        }
        lbl.visible = true;
        lbl.text = `[${dbg.btStatus}] ${dbg.activeNode}\n${dbg.intent} | D:${dbg.dangerScore.toFixed(1)}`;
        lbl.position.set(rx, ry + 16);
      }
    }

    for (const [id, lbl] of this.labelPool.entries()) {
      if (!activeLabels.has(id)) {
        lbl.visible = false;
      }
    }

    // Live FPS + active object pool counts
    const counts = poolCounts as Record<string, PoolMetric | undefined> | undefined;
    const projCount = formatPoolMetric(counts?.projectiles, snapshot.projectiles.length);
    const zoneCount = formatPoolMetric(counts?.zones, snapshot.zones.length);
    const partCount = formatPoolMetric(counts?.particles, snapshot.particles.length);
    const popupCount = formatPoolMetric(counts?.popups, snapshot.popups.length);
    const brawlerCount = brawlers.filter((u) => u.alive).length;
    const coreCount = snapshot.cores.filter((c) => c.active).length;

    this.hudText.text =
      `DEBUG OVERLAY [F3]  |  GFX: ${this.quality.toUpperCase()}\n` +
      `FPS: ${Math.round(this.emaFps)}  |  ${snapshot.mode.toUpperCase()} / ${snapshot.mapId.toUpperCase()}\n` +
      `BRAWLERS: ${brawlerCount}/${brawlers.length}  CORES: ${coreCount}\n` +
      `POOLS -> PROJ: ${projCount}  ZONES: ${zoneCount}\n` +
      `PARTICLES: ${partCount}  POPUPS: ${popupCount}`;
  }

  public destroy(): void {
    for (const lbl of this.labelPool.values()) {
      lbl.destroy();
    }
    this.labelPool.clear();
    this.worldContainer.destroy({ children: true });
    this.screenContainer.destroy({ children: true });
  }
}
