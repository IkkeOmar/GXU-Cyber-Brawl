import {
  CENTRAL_CORE_TILE,
  GRID_HEIGHT,
  GRID_WIDTH,
  MAPS,
  TILE_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  cloneMapGrid,
  tileToWorldCenter,
} from '../data/maps';
import type {
  BrawlerState,
  ControlZoneDef,
  ControlZoneState,
  JumpPadDef,
  JumpPadState,
  MapDefinition,
  MapId,
  OverchargeNodeDef,
  OverchargeNodeState,
  TileType,
  Vec2,
} from '../types';
import type { SpatialGrid } from './SpatialGrid';

export const BRAWLER_RADIUS = 0.4 * TILE_SIZE; // 19.2 px (diameter = 0.8 tiles = 38.4 px)
export const FLASH_COOLDOWN_SEC = 10;
export const FLASH_RANGE_TILES = 3.8;
export const BUSH_REVEAL_TILES = 2.0;
export const DEFAULT_CRATE_HP = 2200;

export type CrateDestroyedListener = (col: number, row: number) => void;
export type CrateRestoredListener = (col: number, row: number) => void;

export interface RaycastHit {
  hit: boolean;
  x: number;
  y: number;
  dist: number;
  col: number;
  row: number;
  tile: TileType;
}

function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return Math.abs(diff);
}

/**
 * Manages the 21x33 symmetrical arena grid, smooth circle-vs-tile wall sliding,
 * destructible crates (with HP & restore listeners), bush stealth rules,
 * line-of-sight queries, and Universal Flash.
 */
export class MapEngine {
  public mapId: MapId = 'cavern';
  public grid: TileType[][] = [];
  public crateHp: number[][] = [];
  public dirtyVersion = 0;

  private readonly crateListeners: Set<CrateDestroyedListener> = new Set();
  private readonly crateRestoredListeners: Set<CrateRestoredListener> = new Set();

  constructor(initialMapId: MapId = 'cavern') {
    this.loadMap(initialMapId);
  }

  public loadMap(mapId: MapId): void {
    this.mapId = mapId;
    this.grid = cloneMapGrid(mapId);
    this.crateHp = Array.from({ length: GRID_HEIGHT }, (_, r) =>
      Array.from({ length: GRID_WIDTH }, (__, c) =>
        this.grid[r][c] === 2 ? DEFAULT_CRATE_HP : 0
      )
    );
    this.dirtyVersion++;
  }

  public onCrateDestroyed(listener: CrateDestroyedListener): () => void {
    this.crateListeners.add(listener);
    return () => {
      this.crateListeners.delete(listener);
    };
  }

  public onCrateRestored(listener: CrateRestoredListener): () => void {
    this.crateRestoredListeners.add(listener);
    return () => {
      this.crateRestoredListeners.delete(listener);
    };
  }

  public isInGrid(col: number, row: number): boolean {
    return col >= 0 && col < GRID_WIDTH && row >= 0 && row < GRID_HEIGHT;
  }

  public getTile(col: number, row: number): TileType {
    if (!this.isInGrid(col, row)) return 1;
    return this.grid[row][col];
  }

  public getTileAtWorld(x: number, y: number): TileType {
    const col = Math.floor(x / TILE_SIZE);
    const row = Math.floor(y / TILE_SIZE);
    return this.getTile(col, row);
  }

  public isSolidTile(tile: TileType): boolean {
    return tile === 1 || tile === 2;
  }

  public isSolidAt(col: number, row: number): boolean {
    return this.isSolidTile(this.getTile(col, row));
  }

  public isWalkableAt(col: number, row: number): boolean {
    return !this.isSolidAt(col, row);
  }

  public isBushAtWorld(x: number, y: number): boolean {
    return this.getTileAtWorld(x, y) === 3;
  }

  public getMapDefinition(): MapDefinition {
    return MAPS[this.mapId];
  }

  public getSpawnPoints(team: 'blue' | 'red'): Vec2[] {
    const def = MAPS[this.mapId];
    return team === 'red' ? def.redSpawns : def.blueSpawns;
  }

  public getCentralCoreWorldPos(): Vec2 {
    return {
      x: CENTRAL_CORE_TILE.x * TILE_SIZE + TILE_SIZE * 0.5,
      y: CENTRAL_CORE_TILE.y * TILE_SIZE + TILE_SIZE * 0.5,
    };
  }

  public getJumpPadDefs(): readonly JumpPadDef[] {
    return MAPS[this.mapId].jumpPads ?? [];
  }

  public getOverchargeNodeDefs(): readonly OverchargeNodeDef[] {
    return MAPS[this.mapId].overchargeNodes ?? [];
  }

  public getControlZoneDef(): ControlZoneDef {
    return (
      MAPS[this.mapId].controlZone ?? {
        centerTile: CENTRAL_CORE_TILE,
        radiusTiles: 3.2,
      }
    );
  }

  public getControlZoneWorld(): { x: number; y: number; radius: number } {
    const def = this.getControlZoneDef();
    const center = tileToWorldCenter(def.centerTile.x, def.centerTile.y);
    return {
      x: center.x,
      y: center.y,
      radius: (def.radiusTiles ?? 3.2) * TILE_SIZE,
    };
  }

  /**
   * Returns true if world position (x, y) lies inside the active control zone
   * (uses runtime ControlZoneState if provided, otherwise falls back to MapDefinition).
   */
  public isInsideControlZone(
    x: number,
    y: number,
    zone?: ControlZoneState | null
  ): boolean {
    const cx = zone ? zone.x : this.getControlZoneWorld().x;
    const cy = zone ? zone.y : this.getControlZoneWorld().y;
    const radius = zone ? zone.radius : this.getControlZoneWorld().radius;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  }

  /**
   * Returns the JumpPadState whose trigger circle contains (x, y) and is off cooldown,
   * or null if none is triggered.
   */
  public findJumpPadTriggerAt(
    x: number,
    y: number,
    pads: readonly JumpPadState[]
  ): JumpPadState | null {
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad.cooldown > 0) continue;
      const dx = x - pad.x;
      const dy = y - pad.y;
      if (dx * dx + dy * dy <= pad.radius * pad.radius) {
        return pad;
      }
    }
    return null;
  }

  /**
   * Finds the nearest JumpPadState to (x, y), optionally filtering to ready pads
   * and within `maxDistPx`.
   */
  public findNearestJumpPad(
    x: number,
    y: number,
    pads: readonly JumpPadState[],
    readyOnly = true,
    maxDistPx = Infinity
  ): JumpPadState | null {
    let best: JumpPadState | null = null;
    let bestDistSq = maxDistPx * maxDistPx;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (readyOnly && pad.cooldown > 0) continue;
      const dx = pad.x - x;
      const dy = pad.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = pad;
      }
    }
    return best;
  }

  /**
   * Finds the nearest OverchargeNodeState to (x, y), optionally filtering to
   * active nodes and within `maxDistPx`.
   */
  public findNearestOverchargeNode(
    x: number,
    y: number,
    nodes: readonly OverchargeNodeState[],
    activeOnly = true,
    maxDistPx = Infinity
  ): OverchargeNodeState | null {
    let best: OverchargeNodeState | null = null;
    let bestDistSq = maxDistPx * maxDistPx;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (activeOnly && !node.active) continue;
      const dx = node.x - x;
      const dy = node.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = node;
      }
    }
    return best;
  }

  /**
   * Damages a destructible crate at (col, row). Returns true if the crate was destroyed.
   */
  public damageCrate(col: number, row: number, damage: number): boolean {
    if (!this.isInGrid(col, row) || damage <= 0) return false;
    if (this.grid[row][col] !== 2) return false;

    this.crateHp[row][col] = Math.max(0, this.crateHp[row][col] - damage);
    if (this.crateHp[row][col] <= 0) {
      return this.destroyCrate(col, row);
    }
    return false;
  }

  /**
   * Destroys a destructible crate (tile 2 -> tile 0) and notifies listeners
   * (such as AI EasyStarJS pathfinding and Simulation respawn timers).
   */
  public destroyCrate(col: number, row: number): boolean {
    if (!this.isInGrid(col, row)) return false;
    if (this.grid[row][col] !== 2) return false;

    this.grid[row][col] = 0;
    this.crateHp[row][col] = 0;
    this.dirtyVersion++;

    for (const listener of this.crateListeners) {
      listener(col, row);
    }
    return true;
  }

  /**
   * Restores a destroyed crate back to tile 2 with full HP and notifies listeners.
   */
  public restoreCrate(col: number, row: number): boolean {
    if (!this.isInGrid(col, row)) return false;
    if (this.grid[row][col] !== 0) return false;

    this.grid[row][col] = 2;
    this.crateHp[row][col] = DEFAULT_CRATE_HP;
    this.dirtyVersion++;

    for (const listener of this.crateRestoredListeners) {
      listener(col, row);
    }
    return true;
  }

  /**
   * Destroys all destructible crates whose AABB intersects the circle (x, y, radiusPx).
   * Returns world centers of destroyed crates.
   */
  public destroyCratesInRadius(x: number, y: number, radiusPx: number): Vec2[] {
    const destroyed: Vec2[] = [];
    const minCol = Math.max(0, Math.floor((x - radiusPx) / TILE_SIZE));
    const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((x + radiusPx) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((y - radiusPx) / TILE_SIZE));
    const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((y + radiusPx) / TILE_SIZE));
    const rSq = radiusPx * radiusPx;

    for (let r = minRow; r <= maxRow; r++) {
      const tileTop = r * TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;
      for (let c = minCol; c <= maxCol; c++) {
        if (this.grid[r][c] !== 2) continue;
        const tileLeft = c * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const cx = Math.max(tileLeft, Math.min(x, tileRight));
        const cy = Math.max(tileTop, Math.min(y, tileBottom));
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= rSq) {
          if (this.destroyCrate(c, r)) {
            destroyed.push({
              x: tileLeft + TILE_SIZE * 0.5,
              y: tileTop + TILE_SIZE * 0.5,
            });
          }
        }
      }
    }
    return destroyed;
  }

  /**
   * Damages all destructible crates whose AABB intersects the circle (x, y, radiusPx).
   * Returns world centers of crates that were destroyed by this damage.
   */
  public damageCratesInRadius(
    x: number,
    y: number,
    radiusPx: number,
    damage: number
  ): Vec2[] {
    const destroyed: Vec2[] = [];
    if (damage <= 0) return destroyed;

    const minCol = Math.max(0, Math.floor((x - radiusPx) / TILE_SIZE));
    const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((x + radiusPx) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((y - radiusPx) / TILE_SIZE));
    const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((y + radiusPx) / TILE_SIZE));
    const rSq = radiusPx * radiusPx;

    for (let r = minRow; r <= maxRow; r++) {
      const tileTop = r * TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;
      for (let c = minCol; c <= maxCol; c++) {
        if (this.grid[r][c] !== 2) continue;
        const tileLeft = c * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const cx = Math.max(tileLeft, Math.min(x, tileRight));
        const cy = Math.max(tileTop, Math.min(y, tileBottom));
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= rSq) {
          if (this.damageCrate(c, r, damage)) {
            destroyed.push({
              x: tileLeft + TILE_SIZE * 0.5,
              y: tileTop + TILE_SIZE * 0.5,
            });
          }
        }
      }
    }
    return destroyed;
  }

  /**
   * Damages destructible crates within a frontal melee cone (ignoring crates behind solid walls).
   * Returns world centers of crates destroyed by this attack.
   */
  public damageCratesInCone(
    x: number,
    y: number,
    angle: number,
    rangePx: number,
    halfConeRad: number,
    damage: number
  ): Vec2[] {
    const destroyed: Vec2[] = [];
    if (damage <= 0) return destroyed;

    const searchR = rangePx + TILE_SIZE * 0.5;
    const minCol = Math.max(0, Math.floor((x - searchR) / TILE_SIZE));
    const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((x + searchR) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((y - searchR) / TILE_SIZE));
    const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((y + searchR) / TILE_SIZE));

    for (let r = minRow; r <= maxRow; r++) {
      const tileTop = r * TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;
      for (let c = minCol; c <= maxCol; c++) {
        if (this.grid[r][c] !== 2) continue;
        const tileLeft = c * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const cx = Math.max(tileLeft, Math.min(x, tileRight));
        const cy = Math.max(tileTop, Math.min(y, tileBottom));
        const dx = cx - x;
        const dy = cy - y;
        const dist = Math.hypot(dx, dy);
        if (dist > rangePx) continue;

        const centerX = tileLeft + TILE_SIZE * 0.5;
        const centerY = tileTop + TILE_SIZE * 0.5;
        const angleToCrate = Math.atan2(centerY - y, centerX - x);
        if (dist > 18 && normalizeAngleDiff(angleToCrate, angle) > halfConeRad + 0.14) {
          continue;
        }

        // Only allow damaging crate if no indestructible wall blocks the ray to its edge
        const wallCheck = this.raycastSegment(x, y, cx, cy, true, 8);
        if (wallCheck.hit && wallCheck.tile === 1) continue;

        if (this.damageCrate(c, r, damage)) {
          destroyed.push({ x: centerX, y: centerY });
        }
      }
    }
    return destroyed;
  }

  /**
   * Checks whether any alive brawler circle overlaps the given tile (col, row).
   */
  public isTileOccupiedByBrawler(
    col: number,
    row: number,
    brawlers: readonly BrawlerState[]
  ): boolean {
    const tileLeft = col * TILE_SIZE;
    const tileRight = tileLeft + TILE_SIZE;
    const tileTop = row * TILE_SIZE;
    const tileBottom = tileTop + TILE_SIZE;

    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive) continue;
      const r = b.radius ?? BRAWLER_RADIUS;
      const cx = Math.max(tileLeft, Math.min(b.x, tileRight));
      const cy = Math.max(tileTop, Math.min(b.y, tileBottom));
      const dx = b.x - cx;
      const dy = b.y - cy;
      if (dx * dx + dy * dy < r * r) {
        return true;
      }
    }
    return false;
  }

  /**
   * Checks whether a circle at (x, y) with `radius` is completely clear of walls,
   * crates, and out-of-bounds areas.
   */
  public hasCircleClearance(
    x: number,
    y: number,
    radius = BRAWLER_RADIUS
  ): boolean {
    if (
      x < radius ||
      x > WORLD_WIDTH - radius ||
      y < radius ||
      y > WORLD_HEIGHT - radius
    ) {
      return false;
    }

    const minCol = Math.max(0, Math.floor((x - radius) / TILE_SIZE));
    const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((x + radius) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((y - radius) / TILE_SIZE));
    const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((y + radius) / TILE_SIZE));
    const rSq = radius * radius - 0.01;

    for (let r = minRow; r <= maxRow; r++) {
      const tileTop = r * TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;
      for (let c = minCol; c <= maxCol; c++) {
        if (!this.isSolidTile(this.grid[r][c])) continue;
        const tileLeft = c * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const cx = Math.max(tileLeft, Math.min(x, tileRight));
        const cy = Math.max(tileTop, Math.min(y, tileBottom));
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy < rSq) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Smooth circle-vs-tile wall sliding.
   * Resolves deepest tile overlap first across 3 passes so characters glide cleanly
   * through 1-tile (48px) corridors (diameter 38.4px => 9.6px clearance) without snagging on tile seams.
   */
  public resolveCircleMovement(
    x: number,
    y: number,
    radius = BRAWLER_RADIUS,
    out: Vec2 = { x, y }
  ): Vec2 {
    let px = Math.max(radius, Math.min(WORLD_WIDTH - radius, x));
    let py = Math.max(radius, Math.min(WORLD_HEIGHT - radius, y));
    const rSq = radius * radius;

    for (let iter = 0; iter < 3; iter++) {
      const minCol = Math.max(0, Math.floor((px - radius) / TILE_SIZE));
      const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((px + radius) / TILE_SIZE));
      const minRow = Math.max(0, Math.floor((py - radius) / TILE_SIZE));
      const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((py + radius) / TILE_SIZE));

      let bestDistSq = rSq;
      let bestCx = 0;
      let bestCy = 0;
      let bestTileCol = -1;
      let bestTileRow = -1;

      for (let r = minRow; r <= maxRow; r++) {
        const tileTop = r * TILE_SIZE;
        const tileBottom = tileTop + TILE_SIZE;
        for (let c = minCol; c <= maxCol; c++) {
          if (!this.isSolidTile(this.grid[r][c])) continue;
          const tileLeft = c * TILE_SIZE;
          const tileRight = tileLeft + TILE_SIZE;
          const cx = Math.max(tileLeft, Math.min(px, tileRight));
          const cy = Math.max(tileTop, Math.min(py, tileBottom));
          const dx = px - cx;
          const dy = py - cy;
          const distSq = dx * dx + dy * dy;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestCx = cx;
            bestCy = cy;
            bestTileCol = c;
            bestTileRow = r;
          }
        }
      }

      if (bestTileCol === -1) break;

      if (bestDistSq > 1e-6) {
        const dist = Math.sqrt(bestDistSq);
        const push = radius - dist + 0.001;
        px += ((px - bestCx) / dist) * push;
        py += ((py - bestCy) / dist) * push;
      } else {
        const tileLeft = bestTileCol * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const tileTop = bestTileRow * TILE_SIZE;
        const tileBottom = tileTop + TILE_SIZE;

        const dLeft = px - tileLeft;
        const dRight = tileRight - px;
        const dTop = py - tileTop;
        const dBottom = tileBottom - py;
        const minEdge = Math.min(dLeft, dRight, dTop, dBottom);

        if (minEdge === dLeft) px = tileLeft - radius;
        else if (minEdge === dRight) px = tileRight + radius;
        else if (minEdge === dTop) py = tileTop - radius;
        else py = tileBottom + radius;
      }

      px = Math.max(radius, Math.min(WORLD_WIDTH - radius, px));
      py = Math.max(radius, Math.min(WORLD_HEIGHT - radius, py));
    }

    out.x = px;
    out.y = py;
    return out;
  }

  /**
   * Universal Flash step-raycast along `angle` up to `maxTiles` (default 3.8 tiles = 182.4px).
   * - Jumps cleanly over 1-tile thick walls/crates & angled corners when clearance exists on the other side.
   * - Probes up to +0.75 tiles past maxDist if the raw endpoint clips a 1-tile wall's far edge.
   * - Stops cleanly in front of genuinely thick 2+ tile walls/crates or map boundaries.
   */
  public flashBlink(
    startX: number,
    startY: number,
    angle: number,
    maxTiles = FLASH_RANGE_TILES,
    radius = BRAWLER_RADIUS
  ): Vec2 {
    const maxDist = maxTiles * TILE_SIZE;
    const probeExtraDist = 0.75 * TILE_SIZE;
    const stepSize = 4;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    let lastValidX = startX;
    let lastValidY = startY;
    let solidRunDist = 0;
    let hitThickWall = false;

    if (!this.hasCircleClearance(lastValidX, lastValidY, radius)) {
      const resolved = this.resolveCircleMovement(startX, startY, radius);
      lastValidX = resolved.x;
      lastValidY = resolved.y;
    }

    // Track distinct solid tiles in current contiguous barrier so angled 1-tile walls
    // (diagonal chord up to ~2.05 tiles) still jump while orthogonal 2-tile walls (96px across) stop.
    let solidTileChanges = 0;
    let prevSolidCol = -1;
    let prevSolidRow = -1;
    let solidEntryX = 0;
    let solidEntryY = 0;

    for (let d = stepSize; d <= maxDist; d += stepSize) {
      const sx = startX + cos * d;
      const sy = startY + sin * d;

      if (
        sx < radius ||
        sx > WORLD_WIDTH - radius ||
        sy < radius ||
        sy > WORLD_HEIGHT - radius
      ) {
        hitThickWall = true;
        break;
      }

      const col = Math.floor(sx / TILE_SIZE);
      const row = Math.floor(sy / TILE_SIZE);
      const tile = this.getTile(col, row);

      if (this.isSolidTile(tile)) {
        if (solidRunDist === 0) {
          solidEntryX = sx;
          solidEntryY = sy;
          solidTileChanges = 1;
          prevSolidCol = col;
          prevSolidRow = row;
        } else if (col !== prevSolidCol || row !== prevSolidRow) {
          solidTileChanges++;
          prevSolidCol = col;
          prevSolidRow = row;
        }
        solidRunDist += stepSize;

        // Check if genuinely inside a 2+ tile thick barrier:
        // If we crossed > 2.05 tiles continuously, OR entered a 2nd solid tile along a straight cardinal axis
        // (i.e. both entry and current tile are adjacent along X or Y with > 1.25 tiles solid run).
        const spanTilesX = Math.abs(col - Math.floor(solidEntryX / TILE_SIZE));
        const spanTilesY = Math.abs(row - Math.floor(solidEntryY / TILE_SIZE));
        const isThickOrthogonal =
          solidTileChanges >= 2 &&
          ((spanTilesX >= 1 && spanTilesY === 0) ||
            (spanTilesY >= 1 && spanTilesX === 0)) &&
          solidRunDist > TILE_SIZE * 1.25;

        if (solidRunDist > TILE_SIZE * 2.05 || isThickOrthogonal) {
          hitThickWall = true;
          break;
        }
      } else {
        solidRunDist = 0;
        solidTileChanges = 0;
        if (this.hasCircleClearance(sx, sy, radius)) {
          lastValidX = sx;
          lastValidY = sy;
        }
      }
    }

    // If the raw endpoint at maxDist clipped a 1-tile wall without hitting a thick 2-tile wall,
    // probe slightly further (up to +0.75 tiles) for the first clear landing spot on the far side.
    if (!hitThickWall) {
      const endX = startX + cos * maxDist;
      const endY = startY + sin * maxDist;
      if (!this.hasCircleClearance(endX, endY, radius)) {
        for (let d = maxDist + stepSize; d <= maxDist + probeExtraDist; d += stepSize) {
          const sx = startX + cos * d;
          const sy = startY + sin * d;
          if (
            sx < radius ||
            sx > WORLD_WIDTH - radius ||
            sy < radius ||
            sy > WORLD_HEIGHT - radius
          ) {
            break;
          }
          const tile = this.getTileAtWorld(sx, sy);
          if (this.isSolidTile(tile)) {
            solidRunDist += stepSize;
            if (solidRunDist > TILE_SIZE * 2.05) {
              break;
            }
          } else {
            solidRunDist = 0;
            if (this.hasCircleClearance(sx, sy, radius)) {
              return { x: sx, y: sy };
            }
          }
        }
      }
    }

    return { x: lastValidX, y: lastValidY };
  }

  /**
   * Updates bush stealth and Jester invisibility flags for all brawlers.
   */
  public updateStealth(brawlers: BrawlerState[], spatialGrid: SpatialGrid): void {
    const revealRadius = BUSH_REVEAL_TILES * TILE_SIZE;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive) {
        b.inBush = false;
        b.visibleToEnemy = false;
        continue;
      }

      b.inBush = b.jumpAirTimer <= 0 && this.isBushAtWorld(b.x, b.y);
      const concealed = b.inBush || b.invisTimer > 0;

      if (!concealed) {
        b.visibleToEnemy = true;
        continue;
      }

      const recentlyActive =
        (b.revealedTimer ?? 0) > 0 ||
        (b.attackAnimTimer ?? 0) > 0 ||
        (b.superAnimTimer > 0 && b.invisTimer <= 0) ||
        (b.hitFlashTimer ?? 0) > 0;

      if (recentlyActive) {
        b.visibleToEnemy = true;
        continue;
      }

      const enemyNearby = spatialGrid.hasEnemyWithin(
        b.x,
        b.y,
        b.team,
        revealRadius
      );
      b.visibleToEnemy = enemyNearby;
    }
  }

  /**
   * Marches along the segment (x1, y1) -> (x2, y2) checking for solid tiles (walls/crates).
   */
  public raycastSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ignoreCrates = false,
    stepPx = 8
  ): RaycastHit {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const totalDist = Math.hypot(dx, dy);
    if (totalDist < 1e-4) {
      const col = Math.floor(x1 / TILE_SIZE);
      const row = Math.floor(y1 / TILE_SIZE);
      const tile = this.getTile(col, row);
      const solid = tile === 1 || (!ignoreCrates && tile === 2);
      return { hit: solid, x: x1, y: y1, dist: 0, col, row, tile };
    }

    const steps = Math.max(1, Math.ceil(totalDist / stepPx));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const sx = x1 + dx * t;
      const sy = y1 + dy * t;
      if (sx < 0 || sx >= WORLD_WIDTH || sy < 0 || sy >= WORLD_HEIGHT) {
        return {
          hit: true,
          x: sx,
          y: sy,
          dist: totalDist * t,
          col: Math.floor(sx / TILE_SIZE),
          row: Math.floor(sy / TILE_SIZE),
          tile: 1,
        };
      }
      const col = Math.floor(sx / TILE_SIZE);
      const row = Math.floor(sy / TILE_SIZE);
      const tile = this.getTile(col, row);
      if (tile === 1 || (!ignoreCrates && tile === 2)) {
        return {
          hit: true,
          x: sx,
          y: sy,
          dist: totalDist * t,
          col,
          row,
          tile,
        };
      }
    }

    return {
      hit: false,
      x: x2,
      y: y2,
      dist: totalDist,
      col: Math.floor(x2 / TILE_SIZE),
      row: Math.floor(y2 / TILE_SIZE),
      tile: this.getTileAtWorld(x2, y2),
    };
  }

  public hasLineOfSight(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ignoreCrates = false
  ): boolean {
    return !this.raycastSegment(x1, y1, x2, y2, ignoreCrates, 10).hit;
  }
}
