import type { MapId, SimulationSnapshot } from '../types';

const TILE_PX = 5;
const GRID_W = 21;
const GRID_H = 33;
const CANVAS_W = GRID_W * TILE_PX; // 105
const CANVAS_H = GRID_H * TILE_PX; // 165
const WORLD_TILE = 48;
const REDRAW_INTERVAL_MS = 60; // ~16.6 Hz throttle for zero CPU/GPU overhead

/**
 * Lightweight tactical minimap rendered to a 105x165 Canvas2D.
 * Caches static walls/bushes onto an offscreen buffer and throttles dynamic
 * redraws to ~16 Hz.
 */
export class TacticalMinimap {
  public readonly container: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly terrainCanvas: HTMLCanvasElement;
  private readonly terrainCtx: CanvasRenderingContext2D | null;

  private cachedMapId: MapId | null = null;
  private lastDrawMs = 0;
  private enabled = true;

  constructor() {
    this.container = document.createElement('div');
    this.container.className = 'hud-minimap-wrap';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud-minimap-canvas';
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext('2d');

    this.terrainCanvas = document.createElement('canvas');
    this.terrainCanvas.width = CANVAS_W;
    this.terrainCanvas.height = CANVAS_H;
    this.terrainCtx = this.terrainCanvas.getContext('2d');

    const label = document.createElement('div');
    label.className = 'hud-minimap-label';
    label.textContent = 'RADAR';

    this.container.append(this.canvas, label);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.container.classList.toggle('hidden', !enabled);
    if (enabled) {
      this.lastDrawMs = 0;
    }
  }

  public reset(): void {
    this.cachedMapId = null;
    this.lastDrawMs = 0;
  }

  public update(snapshot: SimulationSnapshot, force = false): void {
    if (!this.enabled || !this.ctx) return;

    const nowMs = performance.now();
    if (!force && nowMs - this.lastDrawMs < REDRAW_INTERVAL_MS) {
      return;
    }
    this.lastDrawMs = nowMs;

    const grid = snapshot.grid;
    if (!grid || grid.length === 0) return;

    if (this.cachedMapId !== snapshot.mapId) {
      this.cachedMapId = snapshot.mapId;
      this.bakeStaticTerrain(grid);
    }

    const ctx = this.ctx;
    ctx.drawImage(this.terrainCanvas, 0, 0);

    // Destructible crates (tile === 2)
    ctx.fillStyle = '#b47b44';
    const rows = grid.length;
    for (let r = 0; r < rows; r++) {
      const row = grid[r];
      const cols = row.length;
      for (let c = 0; c < cols; c++) {
        if (row[c] === 2) {
          ctx.fillRect(c * TILE_PX + 1, r * TILE_PX + 1, TILE_PX - 2, TILE_PX - 2);
        }
      }
    }

    const scale = TILE_PX / WORLD_TILE;

    // Control Zone (Cyber Control mode)
    if (snapshot.controlZone) {
      const cz = snapshot.controlZone;
      const cx = cz.x * scale;
      const cy = cz.y * scale;
      const cr = cz.radius * scale;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, Math.PI * 2);
      if (cz.contested) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.24)';
        ctx.strokeStyle = '#fbbf24';
      } else if (cz.controllingTeam === 'blue') {
        ctx.fillStyle = 'rgba(34, 230, 255, 0.22)';
        ctx.strokeStyle = '#22e6ff';
      } else if (cz.controllingTeam === 'red') {
        ctx.fillStyle = 'rgba(255, 59, 92, 0.24)';
        ctx.strokeStyle = '#ff3b5c';
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      }
      ctx.lineWidth = 1.4;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Jump Pads
    for (let i = 0; i < snapshot.jumpPads.length; i++) {
      const pad = snapshot.jumpPads[i];
      const px = pad.x * scale;
      const py = pad.y * scale;
      ctx.fillStyle = pad.cooldown <= 0 ? '#38bdf8' : 'rgba(56, 189, 248, 0.35)';
      ctx.fillRect(px - 2, py - 2, 4, 4);
    }

    // Overcharge Nodes
    for (let i = 0; i < snapshot.overchargeNodes.length; i++) {
      const node = snapshot.overchargeNodes[i];
      const nx = node.x * scale;
      const ny = node.y * scale;
      ctx.beginPath();
      ctx.arc(nx, ny, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = node.active ? '#facc15' : 'rgba(250, 204, 21, 0.25)';
      ctx.fill();
    }

    // Active Energy Cores (Core Grab)
    if (snapshot.cores.length > 0) {
      ctx.fillStyle = '#fde047';
      for (let i = 0; i < snapshot.cores.length; i++) {
        const core = snapshot.cores[i];
        if (!core.active) continue;
        ctx.fillRect(core.x * scale - 1.5, core.y * scale - 1.5, 3, 3);
      }
    }

    // Horde Supply Drops
    if (snapshot.horde?.supplyDrops && snapshot.horde.supplyDrops.length > 0) {
      const drops = snapshot.horde.supplyDrops;
      for (let i = 0; i < drops.length; i++) {
        const drop = drops[i];
        if (!drop.active) continue;
        ctx.fillStyle = drop.kind === 'medkit' ? '#22f59a' : '#facc15';
        ctx.fillRect(drop.x * scale - 2, drop.y * scale - 2, 4, 4);
      }
    }

    // Brawlers (allies always shown; enemies shown when visibleToEnemy)
    const playerTeam = snapshot.player?.team ?? 'blue';
    for (let i = 0; i < snapshot.brawlers.length; i++) {
      const b = snapshot.brawlers[i];
      if (!b.alive) continue;
      const isAlly = b.team === playerTeam;
      if (!isAlly && !b.visibleToEnemy) continue;

      const bx = b.x * scale;
      const by = b.y * scale;

      ctx.beginPath();
      ctx.arc(bx, by, b.isPlayer ? 3.5 : 2.7, 0, Math.PI * 2);
      if (b.isPlayer) {
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#22e6ff';
        ctx.stroke();

        // Aim direction pip
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(
          bx + Math.cos(b.aimAngle) * 6,
          by + Math.sin(b.aimAngle) * 6
        );
        ctx.strokeStyle = '#22e6ff';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else {
        ctx.fillStyle = isAlly ? '#22e6ff' : '#ff4d6d';
        ctx.fill();
      }
    }
  }

  private bakeStaticTerrain(grid: number[][]): void {
    const ctx = this.terrainCtx;
    if (!ctx) return;

    ctx.fillStyle = '#070c16';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    const rows = grid.length;
    for (let r = 0; r < rows; r++) {
      const row = grid[r];
      const cols = row.length;
      for (let c = 0; c < cols; c++) {
        const t = row[c];
        if (t === 1) {
          ctx.fillStyle = '#283c5e';
          ctx.fillRect(c * TILE_PX, r * TILE_PX, TILE_PX, TILE_PX);
        } else if (t === 3) {
          ctx.fillStyle = '#144d3f';
          ctx.fillRect(c * TILE_PX, r * TILE_PX, TILE_PX, TILE_PX);
        } else if (t === 4) {
          ctx.fillStyle = 'rgba(34, 230, 255, 0.25)';
          ctx.fillRect(c * TILE_PX, r * TILE_PX, TILE_PX, TILE_PX);
        }
      }
    }
  }
}
