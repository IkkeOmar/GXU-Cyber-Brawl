import type {
  ControlZoneDef,
  JumpPadDef,
  MapDefinition,
  MapId,
  OverchargeNodeDef,
  TileType,
  Vec2,
} from '../types';

export const TILE_SIZE = 48;
export const GRID_WIDTH = 21;
export const GRID_HEIGHT = 33;
export const WORLD_WIDTH = GRID_WIDTH * TILE_SIZE; // 1008 px
export const WORLD_HEIGHT = GRID_HEIGHT * TILE_SIZE; // 1584 px

export const RED_SPAWNS: Vec2[] = [
  { x: 3, y: 1 },
  { x: 10, y: 1 },
  { x: 17, y: 1 },
];

export const BLUE_SPAWNS: Vec2[] = [
  { x: 3, y: 31 },
  { x: 10, y: 31 },
  { x: 17, y: 31 },
];

export const CENTRAL_CORE_TILE: Vec2 = { x: 10, y: 16 };

/**
 * Builds a guaranteed 4-way symmetrical 21x33 tile grid from a top-left quadrant
 * stamp function (rows 0..16, cols 0..10), then places the central core tile at (10,16)
 * and keeps all spawn tiles & immediate exits unobstructed.
 */
function buildSymmetricGrid(
  paintQuadrant: (setSym: (col: number, row: number, tile: TileType) => void) => void
): TileType[][] {
  const grid: TileType[][] = Array.from({ length: GRID_HEIGHT }, () =>
    Array.from({ length: GRID_WIDTH }, () => 0 as TileType)
  );

  const setSym = (col: number, row: number, tile: TileType): void => {
    if (col < 0 || col >= GRID_WIDTH || row < 0 || row >= GRID_HEIGHT) return;
    const mirrorCol = GRID_WIDTH - 1 - col;
    const mirrorRow = GRID_HEIGHT - 1 - row;
    grid[row][col] = tile;
    grid[row][mirrorCol] = tile;
    grid[mirrorRow][col] = tile;
    grid[mirrorRow][mirrorCol] = tile;
  };

  paintQuadrant(setSym);

  // Enforce central objective core and keep spawn tiles + immediate 3x3 spawn pads clear
  grid[CENTRAL_CORE_TILE.y][CENTRAL_CORE_TILE.x] = 4;
  for (const s of [...RED_SPAWNS, ...BLUE_SPAWNS]) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = s.x + dx;
        const ny = s.y + dy;
        if (nx >= 0 && nx < GRID_WIDTH && ny >= 0 && ny < GRID_HEIGHT) {
          if (grid[ny][nx] === 1 || grid[ny][nx] === 2) {
            grid[ny][nx] = 0;
          }
        }
      }
    }
    grid[s.y][s.x] = 0;
  }

  return grid;
}

/**
 * Helper to create 4-way symmetrical JumpPadDefs from a single top-left quadrant template.
 */
function buildSymmetricJumpPads(
  prefix: string,
  tile: Vec2,
  targetTile: Vec2,
  airDuration = 0.55,
  cooldownSec = 4.0
): JumpPadDef[] {
  const mc = GRID_WIDTH - 1 - tile.x;
  const mr = GRID_HEIGHT - 1 - tile.y;
  const tmc = GRID_WIDTH - 1 - targetTile.x;
  const tmr = GRID_HEIGHT - 1 - targetTile.y;
  return [
    { id: `${prefix}_tl`, tile: { x: tile.x, y: tile.y }, targetTile: { x: targetTile.x, y: targetTile.y }, airDuration, cooldownSec },
    { id: `${prefix}_tr`, tile: { x: mc, y: tile.y }, targetTile: { x: tmc, y: targetTile.y }, airDuration, cooldownSec },
    { id: `${prefix}_bl`, tile: { x: tile.x, y: mr }, targetTile: { x: targetTile.x, y: tmr }, airDuration, cooldownSec },
    { id: `${prefix}_br`, tile: { x: mc, y: mr }, targetTile: { x: tmc, y: tmr }, airDuration, cooldownSec },
  ];
}

/**
 * Helper to create horizontally symmetrical mid-line OverchargeNodeDefs (equidistant from Blue & Red).
 */
function buildSymmetricOverchargeNodes(
  prefix: string,
  leftCol: number,
  row = CENTRAL_CORE_TILE.y,
  initialDelaySec = 15,
  respawnSec = 25
): OverchargeNodeDef[] {
  const rightCol = GRID_WIDTH - 1 - leftCol;
  return [
    { id: `${prefix}_left`, tile: { x: leftCol, y: row }, initialDelaySec, respawnSec },
    { id: `${prefix}_right`, tile: { x: rightCol, y: row }, initialDelaySec, respawnSec },
  ];
}

/**
 * 1. Neon Sub-Cavern:
 * Refined 3-lane cavern inspired by the 21x33 blueprint with 2-tile spawn shields,
 * Flash-jumpable 1-tile L-walls, lush outer bush corridors, flank Jump Pads,
 * mid-flank Overcharge Nodes, and a wide 3-entry crate-guarded core/control pit.
 */
const CAVERN_GRID: TileType[][] = buildSymmetricGrid((set) => {
  // 2-tile spawn cover shields (clean exits on both sides)
  set(2, 3, 1);
  set(3, 3, 1);
  set(9, 3, 1);
  set(10, 3, 1);

  // Spawn lane divider (rows 2..3 so spawns have wide 2-tile exits behind and ahead)
  set(6, 2, 1);
  set(6, 3, 1);

  // Outer flank wall (col 0, rows 6..12) + continuous flank bush corridor (cols 1..2)
  for (let r = 6; r <= 12; r++) set(0, r, 1);
  for (let r = 6; r <= 11; r++) {
    set(1, r, 3);
    set(2, r, 3);
  }

  // Upper Flash-jumpable 1-tile L-wall & breakable crate cover (wide 2+ tile pathways, zero deadlocks)
  set(3, 7, 1);
  set(4, 7, 1);
  set(3, 8, 1);
  set(7, 6, 2);
  set(7, 7, 1);
  set(8, 7, 1);

  // Mid-flank cover & bush alcove around Overcharge Node (3,16) — wide 2+ tile exits
  set(0, 15, 1);
  set(0, 16, 1);
  set(1, 14, 3);
  set(1, 15, 3);
  set(1, 16, 3);
  set(2, 14, 2);
  set(3, 14, 2);

  // Central core / control pit walls (1-tile thick Flash-able cover, wide 3-tile side entries at rows 15..17)
  set(7, 11, 1);
  set(8, 11, 1);
  set(7, 12, 1);
  set(6, 13, 1);
  set(6, 14, 1);

  // Mid-lane destructible crate chokepoint (row 10, cols 9..11)
  set(9, 10, 2);
  set(10, 10, 2);

  // Interior stealth ambush bushes around the central arena
  for (let c = 8; c <= 10; c++) set(c, 12, 3);
  for (let r = 14; r <= 16; r++) set(7, r, 3);
});

const CAVERN_JUMP_PADS: JumpPadDef[] = buildSymmetricJumpPads(
  'cavern_pad',
  { x: 2, y: 5 },
  { x: 4, y: 12 },
  0.55,
  4.0
);
const CAVERN_OVERCHARGE_NODES: OverchargeNodeDef[] = buildSymmetricOverchargeNodes(
  'cavern_oc',
  3,
  16,
  15,
  25
);
const CAVERN_CONTROL_ZONE: ControlZoneDef = {
  centerTile: { ...CENTRAL_CORE_TILE },
  radiusTiles: 3.3,
};

/**
 * 2. The Underbelly Void:
 * Open-sightline reactor conduit with 2-tile spawn bunkers, staggered 1-tile diagonal
 * baffles for Flash plays (zero dead-end pockets), flank bush islands, Jump Pads, and Overcharge Nodes.
 */
const VOID_GRID: TileType[][] = buildSymmetricGrid((set) => {
  // 2-tile spawn cover shields
  set(2, 3, 1);
  set(3, 3, 1);
  set(9, 3, 1);
  set(10, 3, 1);

  // Upper lane reactor pylons (cols 5..6, rows 5..6)
  set(5, 5, 1);
  set(6, 5, 1);
  set(5, 6, 2);
  set(6, 6, 2);

  // Mid-sightline crate chokepoints (row 7, cols 9..11)
  set(9, 7, 2);
  set(10, 7, 2);

  // Outer flank barrier + stealth bush islands (cols 0..3, rows 7..10)
  set(0, 8, 1);
  set(0, 9, 1);
  set(0, 10, 1);
  set(1, 9, 2);
  for (let r = 7; r <= 10; r++) {
    set(2, r, 3);
    set(3, r, 3);
  }

  // Staggered 1-tile Flash-jumpable conduit baffles (clean 2-tile diagonal flow, no pockets)
  set(6, 10, 1);
  set(7, 10, 1);
  set(5, 12, 1);
  set(5, 13, 1);

  // Mid-flank ambush bush strip & breakable cover (rows 14..16, cols 1..2; open Overcharge alcove at col 4)
  for (let r = 14; r <= 16; r++) {
    set(1, r, 3);
    set(2, r, 3);
  }
  set(2, 13, 2);

  // Central reactor corners (1-tile thick Flash-able cover shielding Control Zone from direct spawn-sniping)
  set(7, 13, 1);
  set(8, 13, 1);
  set(7, 14, 1);

  // Core ring bushes
  set(9, 12, 3);
  set(10, 12, 3);
  set(6, 15, 3);
  set(6, 16, 3);
});

const VOID_JUMP_PADS: JumpPadDef[] = buildSymmetricJumpPads(
  'void_pad',
  { x: 1, y: 6 },
  { x: 4, y: 14 },
  0.55,
  4.0
);
const VOID_OVERCHARGE_NODES: OverchargeNodeDef[] = buildSymmetricOverchargeNodes(
  'void_oc',
  4,
  16,
  15,
  25
);
const VOID_CONTROL_ZONE: ControlZoneDef = {
  centerTile: { ...CENTRAL_CORE_TILE },
  radiusTiles: 3.4,
};

/**
 * 3. Plasma Foundry:
 * Crimson & molten orange industrial forge with 2-tile spawn blast shields,
 * staggered furnace walls, Flash-able slag trenches, destructible mid crates, and wide 2+ tile lanes.
 */
const FOUNDRY_GRID: TileType[][] = buildSymmetricGrid((set) => {
  // 2-tile spawn blast shields
  set(3, 3, 1);
  set(4, 3, 1);
  set(9, 3, 1);
  set(10, 3, 1);

  // Flank vent bush corridor (cols 1..2, rows 6..12)
  for (let r = 6; r <= 12; r++) {
    set(1, r, 3);
    set(2, r, 3);
  }

  // Staggered furnace lane walls (1-tile thick for Flash plays, wide 2+ tile lanes around)
  set(5, 6, 1);
  set(5, 7, 1);
  set(6, 7, 1);
  set(4, 8, 2);

  // Mid-upper slag chokepoint (breakable crates + central flank cover blocking spawn-sniping, wide 2-tile diagonal clearance)
  set(6, 9, 1);
  set(7, 9, 1);
  set(9, 8, 2);
  set(10, 8, 2);
  set(4, 11, 1);
  set(4, 12, 1);

  // Outer molten wall + flank bush/crate pocket (rows 13..16; col 0 open at rows 15..17 so no dead-end)
  set(0, 13, 1);
  set(0, 14, 1);
  set(1, 14, 3);
  set(1, 15, 3);
  set(1, 16, 3);
  set(3, 14, 2);

  // Inner forge ring around core / control zone (wide 3-tile side entries at rows 15..17)
  set(8, 11, 1);
  set(9, 11, 2);
  set(10, 11, 2);
  set(6, 13, 1);
  set(6, 14, 1);

  // Interior forge ambush vents
  set(8, 12, 3);
  set(9, 12, 3);
  set(7, 14, 3);
  set(7, 15, 3);
  set(7, 16, 3);
});

const FOUNDRY_JUMP_PADS: JumpPadDef[] = buildSymmetricJumpPads(
  'foundry_pad',
  { x: 7, y: 5 },
  { x: 4, y: 13 },
  0.55,
  4.0
);
const FOUNDRY_OVERCHARGE_NODES: OverchargeNodeDef[] = buildSymmetricOverchargeNodes(
  'foundry_oc',
  2,
  16,
  14,
  24
);
const FOUNDRY_CONTROL_ZONE: ControlZoneDef = {
  centerTile: { ...CENTRAL_CORE_TILE },
  radiusTiles: 3.2,
};

/**
 * 4. Cryo-Nexus:
 * Icy cryo-blue & violet cyber vault with 2-tile spawn cryo-barriers, symmetrical
 * prism pylons, stealth frost-mist corridors, flank Jump Pads, and wide mid-arena rotations.
 */
const NEXUS_GRID: TileType[][] = buildSymmetricGrid((set) => {
  // 2-tile spawn cryo-barriers
  set(2, 3, 1);
  set(3, 3, 1);
  set(9, 3, 1);
  set(10, 3, 1);

  // Upper prism pylons (1-tile thick L-prisms) + flank crate caches (wide lanes)
  set(5, 6, 1);
  set(6, 6, 1);
  set(5, 7, 1);
  set(6, 7, 2);
  set(9, 6, 2);

  // Frost-mist flank corridor (cols 1..2, rows 7..12)
  for (let r = 7; r <= 12; r++) {
    set(1, r, 3);
    set(2, r, 3);
  }
  set(3, 9, 2);

  // Side vault wall & mid-flank bushes (wide 2+ tile lanes around Overcharge Node at (3,16))
  set(0, 12, 1);
  set(0, 13, 1);
  set(0, 14, 1);
  set(1, 15, 3);
  set(1, 16, 3);
  set(2, 15, 3);
  set(2, 16, 3);
  set(3, 13, 1);
  set(3, 14, 2);

  // Central cryo-nexus prism shields (1-tile Flash-jumpable walls, wide 3-tile side entries)
  set(7, 11, 1);
  set(8, 11, 1);
  set(7, 12, 1);
  set(6, 14, 1);
  set(9, 10, 2);
  set(10, 10, 2);

  // Interior frost-mist stealth rings
  set(8, 12, 3);
  set(9, 12, 3);
  set(10, 12, 3);
  set(7, 14, 3);
  set(7, 15, 3);
});

const NEXUS_JUMP_PADS: JumpPadDef[] = buildSymmetricJumpPads(
  'nexus_pad',
  { x: 2, y: 5 },
  { x: 5, y: 13 },
  0.55,
  4.0
);
const NEXUS_OVERCHARGE_NODES: OverchargeNodeDef[] = buildSymmetricOverchargeNodes(
  'nexus_oc',
  3,
  16,
  15,
  25
);
const NEXUS_CONTROL_ZONE: ControlZoneDef = {
  centerTile: { ...CENTRAL_CORE_TILE },
  radiusTiles: 3.3,
};

export const MAPS: Record<MapId, MapDefinition> = {
  cavern: {
    id: 'cavern',
    name: 'Neon Sub-Cavern',
    subtitle: 'Sector 07 // Bio-Luminous Trench',
    description:
      'Bio-luminous 3-lane cavern with 2-tile spawn cover, flank Jump Pads, mid-flank Overcharge Nodes, deep bush corridors, and wide 3-entry mid pit.',
    width: GRID_WIDTH,
    height: GRID_HEIGHT,
    tileSize: TILE_SIZE,
    grid: CAVERN_GRID,
    redSpawns: RED_SPAWNS,
    blueSpawns: BLUE_SPAWNS,
    coreSpawns: [CENTRAL_CORE_TILE],
    jumpPads: CAVERN_JUMP_PADS,
    overchargeNodes: CAVERN_OVERCHARGE_NODES,
    controlZone: CAVERN_CONTROL_ZONE,
    theme: {
      floorPrimary: '#101926',
      floorSecondary: '#142030',
      wallTop: '#243447',
      wallSide: '#16212e',
      wallAccent: '#22e6ff',
      crateFill: '#b45309',
      crateGlow: '#fbbf24',
      bushFill: '#065f46',
      bushGlow: '#22f59a',
      coreGlow: '#c084fc',
      ambientHex: '#0a121d',
    },
  },
  void: {
    id: 'void',
    name: 'The Underbelly Void',
    subtitle: 'Sector 13 // Deep Reactor Conduit',
    description:
      'Open-sightline reactor conduit with twin flank Jump Pads, mid-flank Overcharge Nodes, staggered Flash-jumpable baffles, and dual bush islands.',
    width: GRID_WIDTH,
    height: GRID_HEIGHT,
    tileSize: TILE_SIZE,
    grid: VOID_GRID,
    redSpawns: RED_SPAWNS,
    blueSpawns: BLUE_SPAWNS,
    coreSpawns: [CENTRAL_CORE_TILE],
    jumpPads: VOID_JUMP_PADS,
    overchargeNodes: VOID_OVERCHARGE_NODES,
    controlZone: VOID_CONTROL_ZONE,
    theme: {
      floorPrimary: '#0d0f1a',
      floorSecondary: '#131628',
      wallTop: '#282344',
      wallSide: '#171429',
      wallAccent: '#ff2ebd',
      crateFill: '#9a3412',
      crateGlow: '#ff7b29',
      bushFill: '#1e1b4b',
      bushGlow: '#a855f7',
      coreGlow: '#22e6ff',
      ambientHex: '#070811',
    },
  },
  foundry: {
    id: 'foundry',
    name: 'Plasma Foundry',
    subtitle: 'Sector 19 // Molten Smelter Core',
    description:
      'Molten industrial forge featuring flank vault Jump Pads, smelter Overcharge Nodes, staggered furnace cover, breakable mid crates, and crimson ambush vents.',
    width: GRID_WIDTH,
    height: GRID_HEIGHT,
    tileSize: TILE_SIZE,
    grid: FOUNDRY_GRID,
    redSpawns: RED_SPAWNS,
    blueSpawns: BLUE_SPAWNS,
    coreSpawns: [CENTRAL_CORE_TILE],
    jumpPads: FOUNDRY_JUMP_PADS,
    overchargeNodes: FOUNDRY_OVERCHARGE_NODES,
    controlZone: FOUNDRY_CONTROL_ZONE,
    theme: {
      floorPrimary: '#170d10',
      floorSecondary: '#1f1216',
      wallTop: '#3b1f24',
      wallSide: '#241215',
      wallAccent: '#ff5e1a',
      crateFill: '#b91c1c',
      crateGlow: '#fb923c',
      bushFill: '#7f1d1d',
      bushGlow: '#f97316',
      coreGlow: '#fbbf24',
      ambientHex: '#12080a',
    },
  },
  nexus: {
    id: 'nexus',
    name: 'Cryo-Nexus',
    subtitle: 'Sector 24 // Sub-Zero Data Vault',
    description:
      'Icy cyber-vault with symmetrical cryo-crystal pylons, high-speed Jump Pads, flank Overcharge Nodes, stealth frost-mist lanes, and wide mid rotations.',
    width: GRID_WIDTH,
    height: GRID_HEIGHT,
    tileSize: TILE_SIZE,
    grid: NEXUS_GRID,
    redSpawns: RED_SPAWNS,
    blueSpawns: BLUE_SPAWNS,
    coreSpawns: [CENTRAL_CORE_TILE],
    jumpPads: NEXUS_JUMP_PADS,
    overchargeNodes: NEXUS_OVERCHARGE_NODES,
    controlZone: NEXUS_CONTROL_ZONE,
    theme: {
      floorPrimary: '#0b1422',
      floorSecondary: '#101d30',
      wallTop: '#1e3554',
      wallSide: '#122136',
      wallAccent: '#38bdf8',
      crateFill: '#4338ca',
      crateGlow: '#67e8f9',
      bushFill: '#1e3a5f',
      bushGlow: '#818cf8',
      coreGlow: '#e879f9',
      ambientHex: '#070e1a',
    },
  },
};

export const MAP_ORDER: MapId[] = ['cavern', 'void', 'foundry', 'nexus'];

export function cloneMapGrid(mapId: MapId): TileType[][] {
  return MAPS[mapId].grid.map((row) => [...row]);
}

export function tileToWorldCenter(col: number, row: number): Vec2 {
  return {
    x: col * TILE_SIZE + TILE_SIZE * 0.5,
    y: row * TILE_SIZE + TILE_SIZE * 0.5,
  };
}

export function worldToTile(x: number, y: number): Vec2 {
  return {
    x: Math.max(0, Math.min(GRID_WIDTH - 1, Math.floor(x / TILE_SIZE))),
    y: Math.max(0, Math.min(GRID_HEIGHT - 1, Math.floor(y / TILE_SIZE))),
  };
}

export function validateMap(map: MapDefinition): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (map.grid.length !== GRID_HEIGHT) {
    errors.push(`${map.id}: expected ${GRID_HEIGHT} rows, got ${map.grid.length}`);
  }
  for (let r = 0; r < map.grid.length; r++) {
    if (map.grid[r].length !== GRID_WIDTH) {
      errors.push(`${map.id}: row ${r} expected ${GRID_WIDTH} cols, got ${map.grid[r].length}`);
      continue;
    }
    for (let c = 0; c < GRID_WIDTH; c++) {
      const val = map.grid[r][c];
      const hVal = map.grid[r][GRID_WIDTH - 1 - c];
      const vVal = map.grid[GRID_HEIGHT - 1 - r][c];
      if (val !== hVal) {
        errors.push(`${map.id}: horizontal asymmetry at (${c},${r})`);
      }
      if (val !== vVal) {
        errors.push(`${map.id}: vertical asymmetry at (${c},${r})`);
      }
    }
  }
  if (map.grid[CENTRAL_CORE_TILE.y]?.[CENTRAL_CORE_TILE.x] !== 4) {
    errors.push(`${map.id}: central core missing at (${CENTRAL_CORE_TILE.x},${CENTRAL_CORE_TILE.y})`);
  }
  for (const s of [...map.redSpawns, ...map.blueSpawns]) {
    if (map.grid[s.y]?.[s.x] !== 0) {
      errors.push(`${map.id}: spawn (${s.x},${s.y}) is blocked`);
    }
  }

  // Validate Jump Pads, Overcharge Nodes, and Control Zone sit on walkable tiles
  const isWalkable = (c: number, r: number): boolean => {
    const t = map.grid[r]?.[c];
    return t === 0 || t === 3 || t === 4;
  };
  for (const pad of map.jumpPads ?? []) {
    if (!isWalkable(pad.tile.x, pad.tile.y)) {
      errors.push(`${map.id}: jumpPad ${pad.id} launch tile (${pad.tile.x},${pad.tile.y}) is blocked`);
    }
    if (!isWalkable(pad.targetTile.x, pad.targetTile.y)) {
      errors.push(`${map.id}: jumpPad ${pad.id} target tile (${pad.targetTile.x},${pad.targetTile.y}) is blocked`);
    }
  }
  for (const node of map.overchargeNodes ?? []) {
    if (!isWalkable(node.tile.x, node.tile.y)) {
      errors.push(`${map.id}: overchargeNode ${node.id} tile (${node.tile.x},${node.tile.y}) is blocked`);
    }
  }
  if (map.controlZone && !isWalkable(map.controlZone.centerTile.x, map.controlZone.centerTile.y)) {
    errors.push(`${map.id}: controlZone center (${map.controlZone.centerTile.x},${map.controlZone.centerTile.y}) is blocked`);
  }

  // Verify zero 1-tile dead-end traps (walkable tile with <= 1 walkable cardinal neighbor)
  for (let r = 0; r < GRID_HEIGHT; r++) {
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (!isWalkable(c, r)) continue;
      let exits = 0;
      if (isWalkable(c + 1, r)) exits++;
      if (isWalkable(c - 1, r)) exits++;
      if (isWalkable(c, r + 1)) exits++;
      if (isWalkable(c, r - 1)) exits++;
      if (exits <= 1) {
        errors.push(`${map.id}: 1-tile dead-end trap at (${c},${r})`);
      }
    }
  }

  // BFS reachability check across walkable tiles (0, 3, 4)
  if (map.redSpawns.length > 0 && map.grid.length === GRID_HEIGHT) {
    const start = map.redSpawns[0];
    const visited = Array.from({ length: GRID_HEIGHT }, () =>
      Array.from({ length: GRID_WIDTH }, () => false)
    );
    const queue: Vec2[] = [start];
    if (map.grid[start.y]?.[start.x] === 0) {
      visited[start.y][start.x] = true;
    }
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const dirs: readonly [number, number][] = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];
      for (const [dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || nx >= GRID_WIDTH || ny < 0 || ny >= GRID_HEIGHT) continue;
        if (visited[ny][nx]) continue;
        const t = map.grid[ny]?.[nx];
        if (t === 0 || t === 3 || t === 4) {
          visited[ny][nx] = true;
          queue.push({ x: nx, y: ny });
        }
      }
    }
    if (!visited[CENTRAL_CORE_TILE.y]?.[CENTRAL_CORE_TILE.x]) {
      errors.push(`${map.id}: central core unreachable from spawn`);
    }
    for (let r = 0; r < GRID_HEIGHT; r++) {
      for (let c = 0; c < GRID_WIDTH; c++) {
        const t = map.grid[r]?.[c];
        if ((t === 0 || t === 3 || t === 4) && !visited[r][c]) {
          errors.push(`${map.id}: unreachable walkable tile at (${c},${r})`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
