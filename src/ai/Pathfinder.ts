import * as EasyStar from 'easystarjs';
import {
  GRID_HEIGHT,
  GRID_WIDTH,
  TILE_SIZE,
  tileToWorldCenter,
  worldToTile,
} from '../data/maps';
import type { TileType, Vec2 } from '../types';

interface BotPathState {
  path: Vec2[];
  pendingInstanceId: number | null;
  lastGoalTile: Vec2 | null;
  lastStartTile: Vec2 | null;
  nextRequestTimer: number;
  lastGridVersion: number;
}

const WALKABLE_TILES: number[] = [0, 3, 4];
const CHARACTER_CLEARANCE_PX = 20.5; // brawler radius (19.2px) + 1.3px corner margin
const MAX_QUERIES_PER_TICK = 2;

/**
 * Asynchronous A* pathfinder wrapping EasyStar.js for the 21x33 arena grid.
 * Staggers 280ms (~3.5 Hz) path requests across bots with per-tick query capping,
 * supports live destructible crate updates, and smooths paths around tile centers
 * with wall-clearance LOS checks to prevent corner snagging.
 */
export class Pathfinder {
  private readonly easystar: EasyStar.js;
  private grid: TileType[][] = [];
  private gridVersion = 0;
  private readonly botStates = new Map<string, BotPathState>();
  private readonly requestIntervalSec = 0.28; // ~3.5 Hz staggered per bot
  private queriesThisTick = 0;

  constructor(iterationsPerCalculation = 80) {
    this.easystar = new EasyStar.js();
    this.easystar.setAcceptableTiles(WALKABLE_TILES);
    this.easystar.enableDiagonals();
    this.easystar.disableCornerCutting();
    this.easystar.setTileCost(0, 1.0);
    this.easystar.setTileCost(3, 0.96); // slight preference for bush cover when equal distance
    this.easystar.setTileCost(4, 1.0);
    this.easystar.setIterationsPerCalculation(iterationsPerCalculation);
  }

  /**
   * Initializes or replaces the full 21x33 navigation grid.
   */
  public setGrid(grid: TileType[][]): void {
    this.cancelAllPending();
    this.grid = grid.map((row) => [...row]);
    this.easystar.setGrid(this.grid as unknown as number[][]);
    this.gridVersion++;
  }

  /**
   * Diffs the simulation grid against the cached navigation grid and updates
   * EasyStar when destructible crates (tile 2) are destroyed or restored.
   */
  public syncGrid(grid: TileType[][]): boolean {
    if (this.grid.length !== grid.length) {
      this.setGrid(grid);
      return true;
    }

    let changed = false;
    for (let r = 0; r < grid.length; r++) {
      const srcRow = grid[r];
      const dstRow = this.grid[r];
      if (!dstRow || dstRow.length !== srcRow.length) {
        this.setGrid(grid);
        return true;
      }
      for (let c = 0; c < srcRow.length; c++) {
        if (dstRow[c] !== srcRow[c]) {
          dstRow[c] = srcRow[c];
          changed = true;
        }
      }
    }

    if (changed) {
      this.easystar.setGrid(this.grid as unknown as number[][]);
      this.gridVersion++;
    }
    return changed;
  }

  /**
   * Explicitly updates a single tile (e.g., when a destructible crate breaks).
   */
  public notifyTileChanged(col: number, row: number, tile: TileType): void {
    if (row < 0 || row >= GRID_HEIGHT || col < 0 || col >= GRID_WIDTH) return;
    if (!this.grid[row]) return;
    if (this.grid[row][col] === tile) return;
    this.grid[row][col] = tile;
    this.easystar.setGrid(this.grid as unknown as number[][]);
    this.gridVersion++;
  }

  /**
   * Registers a bot with a staggered timer offset so path requests spread across frames.
   */
  public registerBot(botId: string, staggerIndex: number, totalBots: number): void {
    const count = Math.max(1, totalBots);
    const phase = ((staggerIndex % count) / count) * this.requestIntervalSec;
    this.botStates.set(botId, {
      path: [],
      pendingInstanceId: null,
      lastGoalTile: null,
      lastStartTile: null,
      nextRequestTimer: phase,
      lastGridVersion: this.gridVersion,
    });
  }

  public clearBot(botId: string): void {
    const state = this.botStates.get(botId);
    if (state && state.pendingInstanceId !== null) {
      this.easystar.cancelPath(state.pendingInstanceId);
    }
    this.botStates.delete(botId);
  }

  public reset(): void {
    this.cancelAllPending();
    this.botStates.clear();
    this.queriesThisTick = 0;
  }

  /**
   * Advances staggered request timers and executes one EasyStar calculation budget step.
   */
  public tick(dt: number): void {
    this.queriesThisTick = 0;
    for (const state of this.botStates.values()) {
      if (state.nextRequestTimer > 0) {
        state.nextRequestTimer = Math.max(0, state.nextRequestTimer - dt);
      }
    }
    if (this.grid.length > 0) {
      this.easystar.calculate();
    }
  }

  public getPath(botId: string): Vec2[] {
    return this.botStates.get(botId)?.path ?? [];
  }

  /**
   * Returns the bot's current smoothed world-space path and schedules a new async
   * A* search when the bot's staggered timer is ready (or on force/grid change).
   */
  public requestPath(
    botId: string,
    startWorld: Vec2,
    targetWorld: Vec2,
    force = false
  ): Vec2[] {
    if (this.grid.length === 0) {
      return [targetWorld];
    }

    let state = this.botStates.get(botId);
    if (!state) {
      this.registerBot(botId, this.botStates.size, this.botStates.size + 1);
      state = this.botStates.get(botId)!;
    }

    const startTile = this.ensureWalkableTile(worldToTile(startWorld.x, startWorld.y));
    const goalTile = this.ensureWalkableTile(worldToTile(targetWorld.x, targetWorld.y));

    // Fast path 1: already on the goal tile and target is clear
    if (
      startTile.x === goalTile.x &&
      startTile.y === goalTile.y &&
      this.isWalkableWorld(targetWorld.x, targetWorld.y, CHARACTER_CLEARANCE_PX * 0.85)
    ) {
      if (state.pendingInstanceId !== null) {
        this.easystar.cancelPath(state.pendingInstanceId);
        state.pendingInstanceId = null;
      }
      state.path = [{ x: targetWorld.x, y: targetWorld.y }];
      state.lastGoalTile = goalTile;
      state.lastStartTile = startTile;
      state.lastGridVersion = this.gridVersion;
      return state.path;
    }

    // Fast path 2: direct line-of-sight with character clearance needs no A* detour.
    if (this.hasLineOfSight(startWorld, targetWorld, CHARACTER_CLEARANCE_PX)) {
      if (state.pendingInstanceId !== null) {
        this.easystar.cancelPath(state.pendingInstanceId);
        state.pendingInstanceId = null;
      }
      state.path = [{ x: targetWorld.x, y: targetWorld.y }];
      state.lastGoalTile = goalTile;
      state.lastStartTile = startTile;
      state.lastGridVersion = this.gridVersion;
      return state.path;
    }

    const goalChanged =
      !state.lastGoalTile ||
      Math.abs(state.lastGoalTile.x - goalTile.x) + Math.abs(state.lastGoalTile.y - goalTile.y) >= 1;
    const startDrifted =
      !state.lastStartTile ||
      Math.abs(state.lastStartTile.x - startTile.x) + Math.abs(state.lastStartTile.y - startTile.y) >= 3;
    const gridChanged = state.lastGridVersion !== this.gridVersion;

    if (gridChanged && state.pendingInstanceId !== null) {
      this.easystar.cancelPath(state.pendingInstanceId);
      state.pendingInstanceId = null;
    }

    const firstWpBlocked =
      state.path.length > 0 &&
      !this.hasLineOfSight(startWorld, state.path[0], CHARACTER_CLEARANCE_PX * 0.9);

    const budgetAvailable = force || this.queriesThisTick < MAX_QUERIES_PER_TICK;
    const shouldQuery =
      force ||
      gridChanged ||
      (state.nextRequestTimer <= 0 &&
        (goalChanged || startDrifted || firstWpBlocked || state.path.length === 0));

    if (shouldQuery && budgetAvailable && state.pendingInstanceId === null) {
      this.queriesThisTick++;
      state.nextRequestTimer = this.requestIntervalSec;
      state.lastGoalTile = goalTile;
      state.lastStartTile = startTile;
      state.lastGridVersion = this.gridVersion;

      const capturedTarget: Vec2 = { x: targetWorld.x, y: targetWorld.y };
      const capturedStart: Vec2 = { x: startWorld.x, y: startWorld.y };
      const instanceId = this.easystar.findPath(
        startTile.x,
        startTile.y,
        goalTile.x,
        goalTile.y,
        (rawPath) => {
          state!.pendingInstanceId = null;
          if (!rawPath || rawPath.length === 0) {
            state!.path = [tileToWorldCenter(goalTile.x, goalTile.y)];
            return;
          }
          state!.path = this.smoothPath(capturedStart, capturedTarget, rawPath);
        }
      );

      if (instanceId !== 0) {
        state.pendingInstanceId = instanceId;
      }
    }

    if (state.path.length === 0) {
      return [tileToWorldCenter(goalTile.x, goalTile.y)];
    }
    return state.path;
  }

  /**
   * Checks whether a tile coordinate is walkable (0 floor, 3 bush, 4 central core).
   */
  public isWalkableTile(col: number, row: number): boolean {
    if (col < 0 || col >= GRID_WIDTH || row < 0 || row >= GRID_HEIGHT) return false;
    const tile = this.grid[row]?.[col];
    return tile === 0 || tile === 3 || tile === 4;
  }

  /**
   * Checks whether a world-space point (with optional circular radius) is free of walls/crates.
   */
  public isWalkableWorld(x: number, y: number, radiusPx = 0): boolean {
    if (
      x - radiusPx < 0 ||
      x + radiusPx >= GRID_WIDTH * TILE_SIZE ||
      y - radiusPx < 0 ||
      y + radiusPx >= GRID_HEIGHT * TILE_SIZE
    ) {
      return false;
    }

    const minCol = Math.floor((x - radiusPx) / TILE_SIZE);
    const maxCol = Math.floor((x + radiusPx) / TILE_SIZE);
    const minRow = Math.floor((y - radiusPx) / TILE_SIZE);
    const maxRow = Math.floor((y + radiusPx) / TILE_SIZE);
    const rSq = radiusPx * radiusPx;

    for (let r = minRow; r <= maxRow; r++) {
      const rowArr = this.grid[r];
      if (!rowArr) return false;
      for (let c = minCol; c <= maxCol; c++) {
        const tile = rowArr[c];
        if (tile !== 0 && tile !== 3 && tile !== 4) {
          if (radiusPx <= 0) return false;
          const rx = Math.max(c * TILE_SIZE, Math.min(x, (c + 1) * TILE_SIZE));
          const ry = Math.max(r * TILE_SIZE, Math.min(y, (r + 1) * TILE_SIZE));
          const dx = x - rx;
          const dy = y - ry;
          if (dx * dx + dy * dy < rSq) {
            return false;
          }
        }
      }
    }
    return true;
  }

  /**
   * Swept circle line-of-sight check against walls (1) and crates (2).
   * Pass clearanceRadiusPx = 0 for thin projectile raycasts, or ~20px for movement LOS.
   */
  public hasLineOfSight(
    from: Vec2,
    to: Vec2,
    clearanceRadiusPx = 0
  ): boolean {
    if (this.grid.length === 0) return true;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return true;

    const stepSize = clearanceRadiusPx > 0 ? 12 : 14;
    const steps = Math.max(1, Math.ceil(dist / stepSize));
    const invSteps = 1 / steps;
    for (let i = 1; i <= steps; i++) {
      const t = i * invSteps;
      const sx = from.x + dx * t;
      const sy = from.y + dy * t;
      if (!this.isWalkableWorld(sx, sy, clearanceRadiusPx)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Thin line-of-sight check that ignores destructible crates (tile 2) — useful for
   * crate-piercing skills like Wave Breaker.
   */
  public hasWallOnlyLineOfSight(from: Vec2, to: Vec2): boolean {
    if (this.grid.length === 0) return true;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return true;

    const steps = Math.max(1, Math.ceil(dist / 14));
    const invSteps = 1 / steps;
    for (let i = 1; i <= steps; i++) {
      const t = i * invSteps;
      const sx = from.x + dx * t;
      const sy = from.y + dy * t;
      const col = Math.floor(sx / TILE_SIZE);
      const row = Math.floor(sy / TILE_SIZE);
      if (col < 0 || col >= GRID_WIDTH || row < 0 || row >= GRID_HEIGHT) return false;
      if (this.grid[row]?.[col] === 1) return false;
    }
    return true;
  }

  /**
   * Returns the nearest walkable tile if (col, row) lands on a wall or crate.
   */
  public findNearestWalkableTile(col: number, row: number): Vec2 {
    return this.ensureWalkableTile({ x: col, y: row });
  }

  private ensureWalkableTile(tile: Vec2): Vec2 {
    const cx = Math.max(0, Math.min(GRID_WIDTH - 1, tile.x));
    const cy = Math.max(0, Math.min(GRID_HEIGHT - 1, tile.y));
    if (this.isWalkableTile(cx, cy)) {
      return { x: cx, y: cy };
    }

    for (let radius = 1; radius <= 5; radius++) {
      let best: Vec2 | null = null;
      let bestDistSq = Infinity;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (this.isWalkableTile(nx, ny)) {
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDistSq) {
              bestDistSq = d2;
              best = { x: nx, y: ny };
            }
          }
        }
      }
      if (best) return best;
    }

    return { x: cx, y: cy };
  }

  /**
   * Converts raw grid coordinates to smoothed world-space waypoints via string pulling
   * while strictly preserving corner clearance so bots never clip wall corners.
   */
  private smoothPath(
    startWorld: Vec2,
    targetWorld: Vec2,
    rawPath: { x: number; y: number }[]
  ): Vec2[] {
    const centers: Vec2[] = rawPath.map((node) => tileToWorldCenter(node.x, node.y));
    // Replace final tile center with exact target position only if it has full brawler clearance
    if (this.isWalkableWorld(targetWorld.x, targetWorld.y, CHARACTER_CLEARANCE_PX)) {
      centers[centers.length - 1] = { x: targetWorld.x, y: targetWorld.y };
    }

    if (centers.length <= 1) {
      return centers;
    }

    // Only skip centers[0] if we have clean clearance LOS directly to centers[1]
    let startIdx = 0;
    const first = centers[0];
    const second = centers[1];
    if (
      first &&
      second &&
      Math.hypot(first.x - startWorld.x, first.y - startWorld.y) < TILE_SIZE * 0.65 &&
      this.hasLineOfSight(startWorld, second, CHARACTER_CLEARANCE_PX)
    ) {
      startIdx = 1;
    }

    const smoothed: Vec2[] = [];
    let anchor = startWorld;
    let i = startIdx;

    while (i < centers.length) {
      let furthest = i;
      for (let j = centers.length - 1; j > i; j--) {
        if (this.hasLineOfSight(anchor, centers[j], CHARACTER_CLEARANCE_PX)) {
          furthest = j;
          break;
        }
      }
      const chosen = centers[furthest];
      smoothed.push(chosen);
      anchor = chosen;
      i = furthest + 1;
    }

    return smoothed;
  }

  private cancelAllPending(): void {
    for (const state of this.botStates.values()) {
      if (state.pendingInstanceId !== null) {
        this.easystar.cancelPath(state.pendingInstanceId);
        state.pendingInstanceId = null;
      }
      state.path = [];
      state.lastStartTile = null;
    }
  }
}
