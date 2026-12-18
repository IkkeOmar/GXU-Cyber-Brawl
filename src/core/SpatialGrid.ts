import { GRID_HEIGHT, GRID_WIDTH, TILE_SIZE } from '../data/maps';
import type { BrawlerState, TeamId } from '../types';

/**
 * O(1) spatial hash grid backed directly by the 21x33 tile arena (48px cells).
 * Uses pre-allocated cell buckets and scratch buffers for zero-allocation queries.
 */
export class SpatialGrid {
  public readonly cols: number;
  public readonly rows: number;
  public readonly cellSize: number;

  private readonly cells: BrawlerState[][];
  private readonly dirtyCells: number[] = [];
  private readonly queryScratch: BrawlerState[] = [];

  constructor(
    cols = GRID_WIDTH,
    rows = GRID_HEIGHT,
    cellSize = TILE_SIZE
  ) {
    this.cols = cols;
    this.rows = rows;
    this.cellSize = cellSize;
    const total = cols * rows;
    this.cells = new Array<BrawlerState[]>(total);
    for (let i = 0; i < total; i++) {
      this.cells[i] = [];
    }
  }

  public clear(): void {
    for (let i = 0; i < this.dirtyCells.length; i++) {
      this.cells[this.dirtyCells[i]].length = 0;
    }
    this.dirtyCells.length = 0;
  }

  private clampCol(col: number): number {
    if (col < 0) return 0;
    if (col >= this.cols) return this.cols - 1;
    return col;
  }

  private clampRow(row: number): number {
    if (row < 0) return 0;
    if (row >= this.rows) return this.rows - 1;
    return row;
  }

  public insert(brawler: BrawlerState): void {
    if (!brawler.alive) return;
    if (!Number.isFinite(brawler.x) || !Number.isFinite(brawler.y)) return;
    const col = this.clampCol(Math.floor(brawler.x / this.cellSize));
    const row = this.clampRow(Math.floor(brawler.y / this.cellSize));
    const idx = row * this.cols + col;
    const bucket = this.cells[idx];
    if (bucket.length === 0) {
      this.dirtyCells.push(idx);
    }
    bucket.push(brawler);
  }

  public rebuild(brawlers: readonly BrawlerState[]): void {
    this.clear();
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (b.alive) {
        this.insert(b);
      }
    }
  }

  /**
   * Queries all alive brawlers whose center is within `radius + entityRadius` of (x, y).
   * Reuses `out` (or an internal scratch array) to avoid heap allocations.
   */
  public queryRadius(
    x: number,
    y: number,
    radius: number,
    includeEntityRadius = true,
    out: BrawlerState[] = this.queryScratch
  ): BrawlerState[] {
    out.length = 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0) {
      return out;
    }
    const pad = includeEntityRadius ? 24 : 0;
    const searchR = radius + pad;
    const minCol = this.clampCol(Math.floor((x - searchR) / this.cellSize));
    const maxCol = this.clampCol(Math.floor((x + searchR) / this.cellSize));
    const minRow = this.clampRow(Math.floor((y - searchR) / this.cellSize));
    const maxRow = this.clampRow(Math.floor((y + searchR) / this.cellSize));

    for (let r = minRow; r <= maxRow; r++) {
      const rowOffset = r * this.cols;
      for (let c = minCol; c <= maxCol; c++) {
        const bucket = this.cells[rowOffset + c];
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (!b.alive) continue;
          const dx = b.x - x;
          const dy = b.y - y;
          const limit = radius + (includeEntityRadius ? (b.radius ?? 19.2) : 0);
          if (dx * dx + dy * dy <= limit * limit) {
            out.push(b);
          }
        }
      }
    }
    return out;
  }

  /**
   * Fast O(1) neighborhood check used by bush-stealth visibility (within 2 tiles of any enemy).
   */
  public hasEnemyWithin(
    x: number,
    y: number,
    selfTeam: TeamId,
    radiusPx: number
  ): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radiusPx) || radiusPx <= 0) {
      return false;
    }
    const rSq = radiusPx * radiusPx;
    const minCol = this.clampCol(Math.floor((x - radiusPx) / this.cellSize));
    const maxCol = this.clampCol(Math.floor((x + radiusPx) / this.cellSize));
    const minRow = this.clampRow(Math.floor((y - radiusPx) / this.cellSize));
    const maxRow = this.clampRow(Math.floor((y + radiusPx) / this.cellSize));

    for (let r = minRow; r <= maxRow; r++) {
      const rowOffset = r * this.cols;
      for (let c = minCol; c <= maxCol; c++) {
        const bucket = this.cells[rowOffset + c];
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (!b.alive || b.team === selfTeam) continue;
          const dx = b.x - x;
          const dy = b.y - y;
          if (dx * dx + dy * dy <= rSq) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Finds the nearest alive enemy within maxRangePx, optionally requiring `visibleToEnemy`.
   */
  public findNearestEnemy(
    x: number,
    y: number,
    selfTeam: TeamId,
    maxRangePx: number,
    requireVisible = true,
    filter?: (enemy: BrawlerState) => boolean
  ): BrawlerState | null {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(maxRangePx) || maxRangePx <= 0) {
      return null;
    }
    const minCol = this.clampCol(Math.floor((x - maxRangePx) / this.cellSize));
    const maxCol = this.clampCol(Math.floor((x + maxRangePx) / this.cellSize));
    const minRow = this.clampRow(Math.floor((y - maxRangePx) / this.cellSize));
    const maxRow = this.clampRow(Math.floor((y + maxRangePx) / this.cellSize));

    let best: BrawlerState | null = null;
    let bestDistSq = maxRangePx * maxRangePx;

    for (let r = minRow; r <= maxRow; r++) {
      const rowOffset = r * this.cols;
      for (let c = minCol; c <= maxCol; c++) {
        const bucket = this.cells[rowOffset + c];
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (!b.alive || b.team === selfTeam) continue;
          if (requireVisible && !b.visibleToEnemy) continue;
          if (filter && !filter(b)) continue;
          const dx = b.x - x;
          const dy = b.y - y;
          const dSq = dx * dx + dy * dy;
          if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            best = b;
          }
        }
      }
    }
    return best;
  }
}
