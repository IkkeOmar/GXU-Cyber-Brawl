import { Container, Graphics, Text } from 'pixi.js';
import { TILE_SIZE } from '../data/maps';
import type {
  BrawlerState,
  BreachPointState,
  OutbreakState,
  OutbreakStationKind,
  OutbreakStationState,
} from '../types';
import type { LightPoolEmitter } from './EntityLayer';

/**
 * Dead Circuit visuals.
 *
 * Driven only by `snapshot.outbreak` and `BrawlerState` — never by simulation internals.
 * Ground decals (barricade frames, kiosk plates) live under the actors; holograms,
 * downed markers and revive rings live above them.
 */

interface BreachVisual {
  lastPlanks: number;
  /** 0..1 rebuild pop played when a plank is repaired. */
  rebuildT: number;
  /** Smoothed tear amount so a plank swings down instead of snapping. */
  tear: number;
}

interface StationVisual {
  label: Text;
  lastCost: string;
  lastAffordable: boolean;
}

const STATION_COLORS: Record<OutbreakStationKind, { base: number; trim: number }> = {
  blind_cache: { base: 0xc084fc, trim: 0xfef08a },
  rig_plating: { base: 0x38bdf8, trim: 0xe0f2fe },
  rig_coil: { base: 0xfacc15, trim: 0xfef08a },
  rig_secondwind: { base: 0x22f59a, trim: 0xdcfce7 },
  charge: { base: 0xa855f7, trim: 0xf3e8ff },
  stim: { base: 0x4ade80, trim: 0xdcfce7 },
};

const STATION_GLYPHS: Record<OutbreakStationKind, string> = {
  blind_cache: '?',
  rig_plating: '▣',
  rig_coil: '⚡',
  rig_secondwind: '✚',
  charge: '◈',
  stim: '✚',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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

export class OutbreakLayer {
  public readonly groundContainer = new Container();
  public readonly overheadContainer = new Container();

  private readonly groundGfx = new Graphics();
  private readonly holoGfx = new Graphics();
  private readonly markerGfx = new Graphics();

  private readonly breachVisuals = new Map<string, BreachVisual>();
  private readonly stationVisuals = new Map<string, StationVisual>();
  private readonly activeIds = new Set<string>();

  constructor() {
    this.groundContainer.label = 'OutbreakGroundLayer';
    this.overheadContainer.label = 'OutbreakOverheadLayer';
    this.holoGfx.blendMode = 'add';
    this.markerGfx.blendMode = 'add';
    this.groundContainer.addChild(this.groundGfx);
    this.overheadContainer.addChild(this.holoGfx, this.markerGfx);
  }

  public update(
    outbreak: OutbreakState | null,
    brawlers: readonly BrawlerState[],
    elapsed: number,
    dt: number,
    emitLightPool?: LightPoolEmitter
  ): void {
    const gg = this.groundGfx;
    const hg = this.holoGfx;
    const mg = this.markerGfx;
    gg.clear();
    hg.clear();
    mg.clear();

    this.activeIds.clear();

    if (outbreak) {
      for (let i = 0; i < outbreak.breaches.length; i++) {
        this.drawBreach(gg, hg, outbreak.breaches[i], elapsed, dt, emitLightPool);
      }
      for (let i = 0; i < outbreak.stations.length; i++) {
        this.drawStation(gg, hg, outbreak.stations[i], outbreak.salvage, elapsed, emitLightPool);
      }
    }

    this.drawDownedBrawlers(mg, brawlers, elapsed, emitLightPool);

    for (const id of this.breachVisuals.keys()) {
      if (!this.activeIds.has('b:' + id)) this.breachVisuals.delete(id);
    }
    for (const [id, vis] of this.stationVisuals.entries()) {
      if (!this.activeIds.has('s:' + id)) {
        vis.label.removeFromParent();
        vis.label.destroy();
        this.stationVisuals.delete(id);
      }
    }
  }

  /**
   * Breach Point: a barricade of planks across the tile. Planks visibly swing down while
   * being torn, pop back in when repaired and the whole frame pulses when zombies push through.
   */
  private drawBreach(
    gg: Graphics,
    hg: Graphics,
    bp: BreachPointState,
    elapsed: number,
    dt: number,
    emitLightPool?: LightPoolEmitter
  ): void {
    this.activeIds.add('b:' + bp.id);

    let vis = this.breachVisuals.get(bp.id);
    if (!vis) {
      vis = { lastPlanks: bp.planks, rebuildT: 0, tear: bp.tearProgress };
      this.breachVisuals.set(bp.id, vis);
    }
    if (bp.planks > vis.lastPlanks) {
      vis.rebuildT = 1;
    }
    vis.lastPlanks = bp.planks;
    vis.rebuildT = Math.max(0, vis.rebuildT - dt * 3.2);
    // Ease toward the authoritative tear progress so the swing reads as motion.
    const tearTarget = bp.planks < bp.maxPlanks || bp.tearProgress > 0 ? bp.tearProgress : 0;
    vis.tear += (tearTarget - vis.tear) * Math.min(1, dt * 14);

    const isOpen = bp.planks <= 0;
    const pulse = clamp(bp.pulse, 0, 1);
    const danger = isOpen ? 1 : clamp(1 - bp.planks / Math.max(1, bp.maxPlanks), 0, 1);
    const w = TILE_SIZE;
    const h = TILE_SIZE;
    const x0 = bp.x - w * 0.5;
    const y0 = bp.y - h * 0.5;
    const frameColor = isOpen ? 0xff3b5c : danger > 0.5 ? 0xfbbf24 : 0x38bdf8;

    // Barricade frame + dark opening behind the planks.
    gg.roundRect(x0 - 3, y0 - 3, w + 6, h + 6, 6).fill({ color: 0x05080f, alpha: 0.88 });
    gg.roundRect(x0 - 3, y0 - 3, w + 6, h + 6, 6).stroke({
      color: frameColor,
      width: 2.4,
      alpha: 0.55 + pulse * 0.45,
    });

    // Planks: bottom-up, so a torn barricade opens from the top.
    const slotH = (h - 8) / Math.max(1, bp.maxPlanks);
    for (let k = 0; k < bp.maxPlanks; k++) {
      const py = y0 + h - 4 - (k + 1) * slotH;
      const intact = k < bp.planks;
      const beingTorn = k === bp.planks && vis.tear > 0.01;
      if (!intact && !beingTorn) {
        // Splinter stubs left where a plank used to be.
        gg.rect(x0 + 2, py + slotH * 0.35, 5, slotH * 0.3)
          .rect(x0 + w - 7, py + slotH * 0.35, 5, slotH * 0.3)
          .fill({ color: 0x1e293b, alpha: 0.9 });
        continue;
      }

      const swing = beingTorn ? vis.tear : 0;
      const pop = intact && vis.rebuildT > 0 && k === bp.planks - 1 ? vis.rebuildT : 0;
      const plankW = (w - 8) * (1 - swing * 0.28) * (1 + pop * 0.12);
      const px = x0 + 4 + (w - 8 - plankW) * 0.5;
      const lift = swing * slotH * 0.5 + pop * -2;
      const plankColor = swing > 0.02 ? 0xfbbf24 : pop > 0.02 ? 0x86efac : 0xb45309;

      gg.roundRect(px, py + lift, plankW, slotH - 2.5, 2)
        .fill({ color: plankColor, alpha: 0.95 })
        .stroke({ color: 0x020617, width: 1.2, alpha: 0.85 });
      // Nail heads.
      gg.circle(px + 3.5, py + lift + (slotH - 2.5) * 0.5, 1.1)
        .circle(px + plankW - 3.5, py + lift + (slotH - 2.5) * 0.5, 1.1)
        .fill({ color: 0x020617, alpha: 0.9 });
    }

    // Pulse + open-breach glow.
    if (pulse > 0.02 || isOpen) {
      const glow = Math.max(pulse, isOpen ? 0.55 + 0.35 * Math.sin(elapsed * 9) : 0);
      hg.roundRect(x0 - 6, y0 - 6, w + 12, h + 12, 9).stroke({
        color: frameColor,
        width: 3 + glow * 3,
        alpha: 0.35 + glow * 0.6,
      });
      hg.roundRect(x0, y0, w, h, 5).fill({ color: frameColor, alpha: 0.1 + glow * 0.18 });
    }

    // Zombies waiting behind the barricade, as warning pips above the frame.
    const queued = Math.min(6, bp.queued);
    for (let k = 0; k < queued; k++) {
      const qx = bp.x - 15 + k * 6;
      hg.circle(qx, y0 - 9, 2.4).fill({ color: 0x4ade80, alpha: 0.9 });
    }

    if (emitLightPool) {
      emitLightPool(bp.x, bp.y, TILE_SIZE * (1.5 + pulse), frameColor, 0.18 + pulse * 0.3 + danger * 0.1);
    }
  }

  /** Buy station: ground plate + holographic kiosk + cost tag that shows affordability. */
  private drawStation(
    gg: Graphics,
    hg: Graphics,
    st: OutbreakStationState,
    salvage: number,
    elapsed: number,
    emitLightPool?: LightPoolEmitter
  ): void {
    this.activeIds.add('s:' + st.id);
    const colors = STATION_COLORS[st.kind];
    const affordable = salvage >= st.cost;
    const ready = st.cooldown <= 0.01;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4 + st.col * 0.7);
    const hold = clamp(st.holdProgress, 0, 1);
    const dim = ready ? 1 : 0.35;

    // Ground plate
    gg.circle(st.x, st.y + 6, 21)
      .fill({ color: 0x060b16, alpha: 0.9 })
      .circle(st.x, st.y + 6, 21)
      .stroke({ color: affordable && ready ? colors.base : 0x334155, width: 2.4, alpha: 0.9 });

    // Holographic kiosk column
    hg.rect(st.x - 13, st.y - 40, 26, 46).fill({ color: colors.base, alpha: 0.12 * dim });
    hg.rect(st.x - 5, st.y - 46, 10, 52).fill({ color: colors.base, alpha: 0.18 * dim });
    hg.roundRect(st.x - 17, st.y - 44, 34, 8, 3).fill({ color: colors.trim, alpha: (0.5 + pulse * 0.3) * dim });
    hg.roundRect(st.x - 17, st.y - 2, 34, 7, 3).fill({ color: colors.base, alpha: 0.75 * dim });

    // Cooldown sweep (station recharging) or hold-to-buy progress ring.
    if (!ready) {
      const pct = clamp(1 - st.cooldown / Math.max(0.1, st.maxCooldown), 0, 1);
      strokeArc(hg, st.x, st.y + 6, 24, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * pct, {
        color: 0x64748b,
        width: 3,
        alpha: 0.9,
        cap: 'round',
      });
    } else if (hold > 0.01) {
      strokeArc(hg, st.x, st.y + 6, 24, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * hold, {
        color: 0xffffff,
        width: 4,
        alpha: 0.95,
        cap: 'round',
      });
    }

    // Affordability ring: green-ish when buyable, red when the squad cannot afford it.
    hg.circle(st.x, st.y + 6, 21 + pulse * 1.5).stroke({
      color: !ready ? 0x475569 : affordable ? colors.base : 0xff3b5c,
      width: 1.8,
      alpha: (affordable ? 0.55 + pulse * 0.35 : 0.5) * dim,
    });

    // Cost tag
    let vis = this.stationVisuals.get(st.id);
    if (!vis) {
      const label = new Text({
        text: '',
        style: {
          fontFamily: 'Orbitron, Rajdhani, sans-serif',
          fontSize: 11,
          fontWeight: '800',
          fill: '#fde047',
          stroke: { color: '#05080f', width: 3 },
        },
        anchor: 0.5,
      });
      this.overheadContainer.addChild(label);
      vis = { label, lastCost: '', lastAffordable: true };
      this.stationVisuals.set(st.id, vis);
    }
    const costText = `${STATION_GLYPHS[st.kind]} ${st.cost}`;
    if (vis.lastCost !== costText) {
      vis.lastCost = costText;
      vis.label.text = costText;
    }
    if (vis.lastAffordable !== affordable) {
      vis.lastAffordable = affordable;
      vis.label.style.fill = affordable ? '#fde047' : '#ff6b81';
    }
    vis.label.position.set(st.x, st.y - 55 - pulse * 2);
    vis.label.alpha = ready ? 1 : 0.5;

    if (emitLightPool) {
      emitLightPool(st.x, st.y, TILE_SIZE * 1.5, colors.base, (affordable ? 0.24 : 0.12) * dim);
    }
  }

  /** Downed brawlers: bleed-out marker + revive progress ring. */
  private drawDownedBrawlers(
    g: Graphics,
    brawlers: readonly BrawlerState[],
    elapsed: number,
    emitLightPool?: LightPoolEmitter
  ): void {
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.downed || !b.alive) continue;

      // Find who is reviving this brawler, if anyone.
      let revive = 0;
      for (let j = 0; j < brawlers.length; j++) {
        const other = brawlers[j];
        if (other.reviveTargetId === b.id && other.reviveProgress > 0) {
          revive = clamp(other.reviveProgress, 0, 1);
          break;
        }
      }

      const bleed = clamp(b.bleedoutTimer / 30, 0, 1);
      const urgent = bleed < 0.35;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (urgent ? 11 : 5));
      const markerColor = revive > 0 ? 0x22f59a : urgent ? 0xff3b5c : 0xfbbf24;

      // Ground ring: outer = bleed-out remaining, inner = revive progress.
      g.circle(b.x, b.y + 2, 26).stroke({
        color: markerColor,
        width: 2.2,
        alpha: 0.45 + pulse * 0.4,
      });
      strokeArc(g, b.x, b.y + 2, 30, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * bleed, {
        color: urgent ? 0xff3b5c : 0xfbbf24,
        width: 3.4,
        alpha: 0.92,
        cap: 'round',
      });
      if (revive > 0) {
        strokeArc(g, b.x, b.y + 2, 22, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * revive, {
          color: 0x22f59a,
          width: 5,
          alpha: 0.98,
          cap: 'round',
        });
      }

      // Floating marker: medic cross that bobs, with a tall beacon so it is findable.
      const my = b.y - 62 - pulse * 4;
      g.rect(b.x - 13, my - 13, 26, 26).fill({ color: markerColor, alpha: 0.2 });
      g.rect(b.x - 3, my - 8, 6, 16)
        .rect(b.x - 8, my - 3, 16, 6)
        .fill({ color: 0xffffff, alpha: 0.95 });
      g.rect(b.x - 13, my - 13, 26, 26).stroke({ color: markerColor, width: 2, alpha: 0.95 });
      g.rect(b.x - 2, b.y - 46, 4, 44).fill({ color: markerColor, alpha: 0.14 + pulse * 0.1 });

      if (emitLightPool) {
        emitLightPool(b.x, b.y, TILE_SIZE * 1.7, markerColor, 0.22 + pulse * 0.14);
      }
    }
  }

  public clear(): void {
    this.groundGfx.clear();
    this.holoGfx.clear();
    this.markerGfx.clear();
    for (const vis of this.stationVisuals.values()) {
      vis.label.removeFromParent();
      vis.label.destroy();
    }
    this.stationVisuals.clear();
    this.breachVisuals.clear();
  }

  public destroy(): void {
    this.clear();
    this.groundContainer.destroy({ children: true });
    this.overheadContainer.destroy({ children: true });
  }
}
