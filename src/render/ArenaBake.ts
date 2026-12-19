import { Texture } from 'pixi.js';
import {
  GRID_HEIGHT,
  GRID_WIDTH,
  MAPS,
  TILE_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from '../data/maps';
import type { MapId, TileType } from '../types';

/**
 * One-time Canvas 2D bakes for the premium arena look.
 *
 * Everything here runs once per map load, never per frame: no PixiJS filters, no
 * render-texture passes. The result is a handful of plain textures that are drawn
 * with ordinary (nearly free) blend modes at runtime.
 */

/** Light comes from the top-left, so every cast shadow falls to the bottom-right. */
export const SHADOW_OFFSET_X = 8;
export const SHADOW_OFFSET_Y = 12;

export interface StaticLightPool {
  x: number;
  y: number;
  radius: number;
  color: number;
  alpha: number;
}

function parseHex(hex: string, fallback = 0x22e6ff): number {
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isNaN(n) ? fallback : n;
}

function mapSeed(mapId: MapId): number {
  switch (mapId) {
    case 'void':
      return 1301;
    case 'foundry':
      return 2207;
    case 'nexus':
      return 3319;
    case 'cavern':
    default:
      return 411;
  }
}

/** Deterministic 0..1 hash so a map always bakes to the same picture. */
function hash2(c: number, r: number, seed: number): number {
  let h = Math.imul(c + 17, 374761393) ^ Math.imul(r + 29, 668265263) ^ Math.imul(seed + 3, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth low-frequency noise (bilinear over a coarse lattice) for large soft value patches. */
function smoothNoise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function supportsCanvasFilter(ctx: CanvasRenderingContext2D): boolean {
  try {
    return typeof ctx.filter === 'string';
  } catch {
    return false;
  }
}

/**
 * Bakes the single multiply texture for the whole arena (1008x1584):
 * per-tile value variance, panel detail, soft offset wall shadows and dark wall-base AO.
 * White leaves the floor untouched; everything else only darkens.
 */
export function bakeArenaOcclusion(grid: TileType[][], mapId: MapId): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = WORLD_WIDTH;
  canvas.height = WORLD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.WHITE;

  const seed = mapSeed(mapId);
  const T = TILE_SIZE;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

  // 1. Floor value variation: broad soft patches + a little per-tile jitter so the
  //    floor stops reading as one flat grid. Kept subtle: the floor stays mid-value.
  for (let r = 0; r < GRID_HEIGHT; r++) {
    const row = grid[r];
    if (!row) continue;
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (row[c] === 1) continue;
      const broad = smoothNoise(c / 3.2, r / 3.2, seed);
      const jitter = hash2(c, r, seed + 11);
      const dark = 0.03 + broad * 0.09 + jitter * 0.05;
      ctx.fillStyle = `rgba(3, 7, 15, ${dark.toFixed(3)})`;
      ctx.fillRect(c * T, r * T, T, T);

      // Inset deck plates: a darker rim with a slightly lighter centre reads as metal panelling.
      const plate = hash2(c, r, seed + 23);
      if (plate > 0.72) {
        ctx.fillStyle = 'rgba(2, 5, 12, 0.085)';
        ctx.fillRect(c * T + 3, r * T + 3, T - 6, T - 6);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(c * T + 5, r * T + 5, T - 10, T - 10);
      }
    }
  }

  // 2. Fine detail: worn seams, scratches and bolts.
  ctx.lineWidth = 1;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    const row = grid[r];
    if (!row) continue;
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (row[c] === 1) continue;
      const x = c * T;
      const y = r * T;
      const h = hash2(c, r, seed + 31);

      if (h > 0.55) {
        ctx.strokeStyle = `rgba(2, 6, 14, ${(0.1 + (h - 0.55) * 0.22).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(x, y + T - 0.5);
        ctx.lineTo(x + T, y + T - 0.5);
        ctx.stroke();
      }
      if (h < 0.34) {
        ctx.strokeStyle = 'rgba(2, 6, 14, 0.14)';
        ctx.beginPath();
        ctx.moveTo(x + T - 0.5, y);
        ctx.lineTo(x + T - 0.5, y + T);
        ctx.stroke();
      }
      if (hash2(c, r, seed + 47) > 0.8) {
        const sx = x + 6 + hash2(c, r, seed + 53) * (T - 16);
        const sy = y + 6 + hash2(c, r, seed + 59) * (T - 16);
        ctx.strokeStyle = 'rgba(2, 6, 14, 0.2)';
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + 5 + hash2(c, r, seed + 61) * 7, sy + 3 + hash2(c, r, seed + 67) * 6);
        ctx.stroke();
      }
      if (hash2(c, r, seed + 71) > 0.86) {
        ctx.fillStyle = 'rgba(2, 6, 14, 0.3)';
        ctx.fillRect(x + 4, y + 4, 2, 2);
        ctx.fillRect(x + T - 6, y + T - 6, 2, 2);
      }
    }
  }

  // 3. Soft offset drop shadows + wall-base ambient occlusion (blurred once, at load).
  const blurred = supportsCanvasFilter(ctx);
  if (blurred) {
    ctx.filter = `blur(${Math.round(T * 0.16)}px)`;
  }
  for (let r = 0; r < GRID_HEIGHT; r++) {
    const row = grid[r];
    if (!row) continue;
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (row[c] !== 1) continue;
      const x = c * T;
      const y = r * T;
      // Directional cast shadow.
      ctx.fillStyle = 'rgba(1, 3, 8, 0.5)';
      ctx.fillRect(x + SHADOW_OFFSET_X, y + SHADOW_OFFSET_Y, T, T);
      // Tight contact AO hugging the wall base on every side.
      ctx.fillStyle = 'rgba(1, 3, 8, 0.42)';
      ctx.fillRect(x - 5, y - 4, T + 10, T + 9);
    }
  }
  // Bushes get a soft contact shadow too (they are static tiles).
  for (let r = 0; r < GRID_HEIGHT; r++) {
    const row = grid[r];
    if (!row) continue;
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (row[c] !== 3) continue;
      ctx.fillStyle = 'rgba(1, 4, 9, 0.4)';
      ctx.beginPath();
      ctx.ellipse(c * T + T * 0.5 + 4, r * T + T * 0.78 + 5, T * 0.52, T * 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (blurred) {
    ctx.filter = 'none';
  }

  // 4. Arena edge falloff so the playable area sits inside a soft pool of light.
  const edge = T * 2.2;
  const sides: Array<[number, number, number, number, number, number, number, number]> = [
    [0, 0, 0, edge, 0, 0, WORLD_WIDTH, edge],
    [0, WORLD_HEIGHT, 0, WORLD_HEIGHT - edge, 0, WORLD_HEIGHT - edge, WORLD_WIDTH, edge],
    [0, 0, edge, 0, 0, 0, edge, WORLD_HEIGHT],
    [WORLD_WIDTH, 0, WORLD_WIDTH - edge, 0, WORLD_WIDTH - edge, 0, edge, WORLD_HEIGHT],
  ];
  for (const [x0, y0, x1, y1, rx, ry, rw, rh] of sides) {
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, 'rgba(1, 3, 8, 0.5)');
    grad.addColorStop(1, 'rgba(1, 3, 8, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(rx, ry, rw, rh);
  }

  return Texture.from(canvas);
}

/**
 * Shared 128x128 overlay drawn on top of every wall sprite: lifts the top face,
 * marks the top/front break with a rim highlight and darkens the front face,
 * so walls read as extruded blocks instead of flat floor decals.
 */
export function createWallShadeTexture(mapId: MapId): Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.EMPTY;

  const theme = MAPS[mapId].theme;
  const accent = parseHex(theme.wallAccent, 0x22e6ff);
  const ar = (accent >> 16) & 0xff;
  const ag = (accent >> 8) & 0xff;
  const ab = accent & 0xff;
  const split = Math.round(size * 0.6);

  // Top face: cool light wash, strongest at the far edge.
  const top = ctx.createLinearGradient(0, 0, 0, split);
  top.addColorStop(0, 'rgba(214, 232, 255, 0.3)');
  top.addColorStop(1, 'rgba(214, 232, 255, 0.08)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, size, split);

  // Front face: clearly darker, darkest where it meets the floor.
  const front = ctx.createLinearGradient(0, split, 0, size);
  front.addColorStop(0, 'rgba(2, 5, 12, 0.34)');
  front.addColorStop(1, 'rgba(2, 5, 12, 0.72)');
  ctx.fillStyle = front;
  ctx.fillRect(0, split, size, size - split);

  // Rim highlight on the lip between top and front face.
  ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, 0.5)`;
  ctx.fillRect(4, split - 3, size - 8, 3);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.fillRect(6, split - 5, size - 12, 2);

  // Left edge catches the light, right edge falls into shade.
  const left = ctx.createLinearGradient(0, 0, 14, 0);
  left.addColorStop(0, 'rgba(226, 240, 255, 0.22)');
  left.addColorStop(1, 'rgba(226, 240, 255, 0)');
  ctx.fillStyle = left;
  ctx.fillRect(0, 0, 14, split);

  const right = ctx.createLinearGradient(size - 18, 0, size, 0);
  right.addColorStop(0, 'rgba(2, 5, 12, 0)');
  right.addColorStop(1, 'rgba(2, 5, 12, 0.34)');
  ctx.fillStyle = right;
  ctx.fillRect(size - 18, 0, 18, size);

  return Texture.from(canvas);
}

/** Small tileable soft haze used by the drifting fog layer (Balanced / High only). */
export function createFogTexture(): Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.EMPTY;

  for (let i = 0; i < 26; i++) {
    const cx = hash2(i, 3, 907) * size;
    const cy = hash2(i, 9, 907) * size;
    const radius = 44 + hash2(i, 15, 907) * 62;
    const alpha = 0.05 + hash2(i, 21, 907) * 0.075;
    // Draw wrapped copies so the texture tiles seamlessly.
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const x = cx + ox * size;
        const y = cy + oy * size;
        const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
        grad.addColorStop(0, `rgba(214, 232, 255, ${alpha.toFixed(3)})`);
        grad.addColorStop(1, 'rgba(214, 232, 255, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
    }
  }
  return Texture.from(canvas);
}

/** A few fixed pools of light per map theme, so the arena is lit in patches, not evenly. */
export function staticLightPoolsFor(mapId: MapId): StaticLightPool[] {
  const theme = MAPS[mapId].theme;
  const accent = parseHex(theme.wallAccent, 0x22e6ff);
  const core = parseHex(theme.coreGlow, 0xc084fc);
  const bush = parseHex(theme.bushGlow, 0x22f59a);
  const W = WORLD_WIDTH;
  const H = WORLD_HEIGHT;
  const R = TILE_SIZE * 3.6;

  switch (mapId) {
    case 'void':
      return [
        { x: W * 0.5, y: H * 0.5, radius: R * 1.5, color: core, alpha: 0.26 },
        { x: W * 0.24, y: H * 0.22, radius: R, color: accent, alpha: 0.2 },
        { x: W * 0.76, y: H * 0.22, radius: R, color: accent, alpha: 0.2 },
        { x: W * 0.24, y: H * 0.78, radius: R, color: core, alpha: 0.2 },
        { x: W * 0.76, y: H * 0.78, radius: R, color: core, alpha: 0.2 },
      ];
    case 'foundry':
      return [
        { x: W * 0.5, y: H * 0.5, radius: R * 1.5, color: accent, alpha: 0.28 },
        { x: W * 0.2, y: H * 0.3, radius: R, color: 0xff7b29, alpha: 0.2 },
        { x: W * 0.8, y: H * 0.3, radius: R, color: 0xff7b29, alpha: 0.2 },
        { x: W * 0.2, y: H * 0.7, radius: R, color: accent, alpha: 0.2 },
        { x: W * 0.8, y: H * 0.7, radius: R, color: accent, alpha: 0.2 },
      ];
    case 'nexus':
      return [
        { x: W * 0.5, y: H * 0.5, radius: R * 1.5, color: accent, alpha: 0.26 },
        { x: W * 0.22, y: H * 0.24, radius: R, color: core, alpha: 0.2 },
        { x: W * 0.78, y: H * 0.24, radius: R, color: accent, alpha: 0.18 },
        { x: W * 0.22, y: H * 0.76, radius: R, color: accent, alpha: 0.18 },
        { x: W * 0.78, y: H * 0.76, radius: R, color: core, alpha: 0.2 },
      ];
    case 'cavern':
    default:
      return [
        { x: W * 0.5, y: H * 0.5, radius: R * 1.5, color: core, alpha: 0.24 },
        { x: W * 0.24, y: H * 0.24, radius: R, color: bush, alpha: 0.2 },
        { x: W * 0.76, y: H * 0.24, radius: R, color: accent, alpha: 0.18 },
        { x: W * 0.24, y: H * 0.76, radius: R, color: accent, alpha: 0.18 },
        { x: W * 0.76, y: H * 0.76, radius: R, color: bush, alpha: 0.2 },
      ];
  }
}
