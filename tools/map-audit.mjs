#!/usr/bin/env node
/**
 * Arena audit — measures each map against the arena-design rules in docs/research/DIGEST.md.
 *
 *   node --experimental-strip-types tools/map-audit.mjs [--json out.json]
 *
 * Metrics per map: 4-way symmetry, connectivity, spawn safety (exits + travel time to centre),
 * longest straight sightline (rows and columns), articulation points that form real chokepoints,
 * dead-end pockets, cover density, open-floor ratio, objective exposure, jump-pad landing exposure.
 * Thresholds come from the research: break straight sightlines longer than ~8 tiles, give every
 * spawn 2–3 exits, avoid dead ends, keep the centre contestable from several sides.
 */
import { writeFileSync } from 'node:fs';

const { MAPS, MAP_ORDER, TILE_SIZE, GRID_WIDTH, GRID_HEIGHT, BLUE_SPAWNS, RED_SPAWNS, CENTRAL_CORE_TILE } =
  await import('../src/data/maps.ts');

const WALKABLE = (t) => t === 0 || t === 3 || t === 4;
const BLOCKS_SIGHT = (t) => t === 1 || t === 2;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const key = (c, r) => r * GRID_WIDTH + c;
const inBounds = (c, r) => c >= 0 && r >= 0 && c < GRID_WIDTH && r < GRID_HEIGHT;

function bfs(grid, start, passable) {
  const dist = new Int32Array(GRID_WIDTH * GRID_HEIGHT).fill(-1);
  const q = [start];
  dist[key(start.x, start.y)] = 0;
  for (let i = 0; i < q.length; i++) {
    const { x, y } = q[i];
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(nx, ny) || !passable(grid[ny][nx])) continue;
      const k = key(nx, ny);
      if (dist[k] !== -1) continue;
      dist[k] = dist[key(x, y)] + 1;
      q.push({ x: nx, y: ny });
    }
  }
  return dist;
}

/** All straight open runs (rows and columns). `band` restricts to the central band around the objective. */
function openRuns(grid, blockers, band = null) {
  const runs = [];
  const inBand = (v) => band === null || Math.abs(v - band) <= band;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    if (!inBand(r)) continue;
    let start = 0;
    for (let c = 0; c <= GRID_WIDTH; c++) {
      const blocked = c === GRID_WIDTH || blockers(grid[r][c]);
      if (blocked) {
        if (c - start > 0) runs.push({ len: c - start, kind: 'row', at: { x: start, y: r } });
        start = c + 1;
      }
    }
  }
  for (let c = 0; c < GRID_WIDTH; c++) {
    if (!inBand(c)) continue;
    let start = 0;
    for (let r = 0; r <= GRID_HEIGHT; r++) {
      const blocked = r === GRID_HEIGHT || blockers(grid[r][c]);
      if (blocked) {
        if (r - start > 0) runs.push({ len: r - start, kind: 'col', at: { x: c, y: start } });
        start = r + 1;
      }
    }
  }
  runs.sort((a, b) => b.len - a.len);
  return runs;
}

function longestRun(grid, blockers) {
  return openRuns(grid, blockers)[0] || { len: 0, kind: '', at: null };
}

/** Articulation points of the walkable graph, with the size of the largest region each one cuts off. */
function articulationPoints(grid) {
  const n = GRID_WIDTH * GRID_HEIGHT;
  const disc = new Int32Array(n).fill(-1);
  const low = new Int32Array(n).fill(-1);
  const parent = new Int32Array(n).fill(-1);
  const result = [];
  let timer = 0;

  const neighbours = (k) => {
    const c = k % GRID_WIDTH;
    const r = (k - c) / GRID_WIDTH;
    const out = [];
    for (const [dx, dy] of DIRS) {
      const nx = c + dx;
      const ny = r + dy;
      if (inBounds(nx, ny) && WALKABLE(grid[ny][nx])) out.push(key(nx, ny));
    }
    return out;
  };

  const dfs = (u, root) => {
    disc[u] = low[u] = timer++;
    let children = 0;
    for (const v of neighbours(u)) {
      if (disc[v] === -1) {
        children++;
        parent[v] = u;
        dfs(v, root);
        low[u] = Math.min(low[u], low[v]);
        if (parent[u] !== -1 && low[v] >= disc[u]) result.push({ tile: u, child: v });
      } else if (v !== parent[u]) {
        low[u] = Math.min(low[u], disc[v]);
      }
    }
    if (parent[u] === -1 && children > 1) result.push({ tile: u, child: -1 });
  };

  for (let k = 0; k < n; k++) {
    if (disc[k] === -1 && WALKABLE(grid[(k - (k % GRID_WIDTH)) / GRID_WIDTH][k % GRID_WIDTH])) dfs(k, k);
  }

  // Size of the region cut off when each articulation tile is removed.
  return result.map((ap) => {
    const c = ap.tile % GRID_WIDTH;
    const r = (ap.tile - c) / GRID_WIDTH;
    const dist = bfs(grid, { x: c, y: r }, () => true); // flood from the tile itself
    const seen = new Uint8Array(n);
    const q = [ap.tile];
    seen[ap.tile] = 1;
    for (let i = 0; i < q.length; i++) {
      for (const v of neighbours(q[i])) {
        if (seen[v]) continue;
        seen[v] = 1;
        q.push(v);
      }
    }
    // Largest component that does not contain the map's largest region.
    const comps = [];
    const visited = new Uint8Array(n);
    visited[ap.tile] = 1;
    for (let k = 0; k < n; k++) {
      if (visited[k] || !WALKABLE(grid[(k - (k % GRID_WIDTH)) / GRID_WIDTH][k % GRID_WIDTH])) continue;
      const stack = [k];
      visited[k] = 1;
      let size = 0;
      while (stack.length) {
        const u = stack.pop();
        size++;
        for (const v of neighbours(u)) {
          if (visited[v]) continue;
          visited[v] = 1;
          stack.push(v);
        }
      }
      comps.push(size);
    }
    comps.sort((a, b) => b - a);
    const cutOff = comps.length > 1 ? comps.slice(1).reduce((a, b) => a + b, 0) : 0;
    void dist;
    return { x: c, y: r, cutOff, comps: comps.length };
  });
}

function lineOfSight(grid, a, b) {
  const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 2;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const c = Math.round(a.x + (b.x - a.x) * t);
    const r = Math.round(a.y + (b.y - a.y) * t);
    if (BLOCKS_SIGHT(grid[r][c])) return false;
  }
  return true;
}

function audit(mapId) {
  const map = MAPS[mapId];
  const grid = map.grid;
  const issues = [];

  // Symmetry
  let asymmetric = 0;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (grid[r][c] !== grid[GRID_HEIGHT - 1 - r][c] || grid[r][c] !== grid[r][GRID_WIDTH - 1 - c]) asymmetric++;
    }
  }
  if (asymmetric > 0) issues.push(`asymmetry: ${asymmetric} tiles differ under mirroring`);

  // Tiles
  let floor = 0;
  let bush = 0;
  let wall = 0;
  let crate = 0;
  let covered = 0;
  let deadTips = 0;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    for (let c = 0; c < GRID_WIDTH; c++) {
      const t = grid[r][c];
      if (t === 1) wall++;
      else if (t === 2) crate++;
      else if (t === 3) bush++;
      else if (t === 0) floor++;
      if (!WALKABLE(t)) continue;
      let adj = 0;
      let nearCover = false;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = c + dx;
          const ny = r + dy;
          if (!inBounds(nx, ny)) continue;
          const nt = grid[ny][nx];
          if ((dx === 0 || dy === 0) && WALKABLE(nt)) adj++;
          if (nt === 1 || nt === 2) nearCover = true;
        }
      }
      if (nearCover) covered++;
      if (adj <= 1) deadTips++;
    }
  }
  const walkable = floor + bush + (grid[CENTRAL_CORE_TILE.y][CENTRAL_CORE_TILE.x] === 4 ? 1 : 0);
  if (deadTips > 0) issues.push(`${deadTips} dead-end tip tiles (a walkable tile with one exit)`);

  // Connectivity
  const fromBlue = bfs(grid, BLUE_SPAWNS[1], WALKABLE);
  let unreachable = 0;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (WALKABLE(grid[r][c]) && fromBlue[key(c, r)] === -1) unreachable++;
    }
  }
  if (unreachable > 0) issues.push(`${unreachable} walkable tiles unreachable from Blue spawn`);

  // Spawn safety
  const spawnStats = [...BLUE_SPAWNS, ...RED_SPAWNS].map((s) => {
    const d = bfs(grid, s, WALKABLE);
    let open = 0;
    for (const [dx, dy] of DIRS) {
      const nx = s.x + dx;
      const ny = s.y + dy;
      if (inBounds(nx, ny) && WALKABLE(grid[ny][nx])) {
        // does this exit lead somewhere (≥ 4 more tiles)?
        let reach = 0;
        const seen = new Set([key(s.x, s.y)]);
        const q = [{ x: nx, y: ny }];
        seen.add(key(nx, ny));
        for (let i = 0; i < q.length && reach < 5; i++) {
          reach++;
          for (const [ex, ey] of DIRS) {
            const ax = q[i].x + ex;
            const ay = q[i].y + ey;
            if (!inBounds(ax, ay) || !WALKABLE(grid[ay][ax]) || seen.has(key(ax, ay))) continue;
            seen.add(key(ax, ay));
            q.push({ x: ax, y: ay });
          }
        }
        if (reach >= 4) open++;
      }
    }
    return { x: s.x, y: s.y, exits: open, toCentre: d[key(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y)] };
  });
  const minExits = Math.min(...spawnStats.map((s) => s.exits));
  const centreTimes = spawnStats.map((s) => s.toCentre);
  const travelSpread = Math.max(...centreTimes) - Math.min(...centreTimes);
  if (minExits < 2) issues.push(`a spawn has only ${minExits} real exit(s)`);
  if (travelSpread > 4) issues.push(`spawn-to-centre travel differs by ${travelSpread} tiles`);

  // Sightlines. The longest attack range in the game is ~9.5 tiles (Cyber-Hunter), so a run only
  // matters beyond that for rotation, not for shooting. Report both: the longest run anywhere and
  // the longest run through the central band, where fights over the objective happen.
  const run = longestRun(grid, BLOCKS_SIGHT);
  const runAt = (kind, index, pos) => {
    const max = kind === 'row' ? GRID_WIDTH : GRID_HEIGHT;
    const get = (i) => (kind === 'row' ? grid[index][i] : grid[i][index]);
    let a = pos;
    let b = pos;
    while (a > 0 && !BLOCKS_SIGHT(get(a - 1))) a--;
    while (b < max - 1 && !BLOCKS_SIGHT(get(b + 1))) b++;
    return { len: b - a + 1, kind, at: kind === 'row' ? { x: a, y: index } : { x: index, y: a } };
  };
  const midRow = runAt('row', CENTRAL_CORE_TILE.y, CENTRAL_CORE_TILE.x);
  const midCol = runAt('col', CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
  const midRun = midRow.len >= midCol.len ? midRow : midCol;
  // Count long runs but ignore the open outer ring (rows/cols 0–1 and last two), which is the
  // intended edge-lane design and sits outside any fight over the objective.
  const longRuns = openRuns(grid, BLOCKS_SIGHT).filter((x) => {
    if (x.len <= 9) return false;
    const idx = x.kind === 'row' ? x.at.y : x.at.x;
    const max = x.kind === 'row' ? GRID_HEIGHT : GRID_WIDTH;
    return idx >= 2 && idx <= max - 3;
  }).length;
  if (midRun.len > 9) issues.push(`central sightline of ${midRun.len} tiles (${midRun.kind} at ${midRun.at.x},${midRun.at.y}) exceeds the longest attack range`);
  if (longRuns > 6) issues.push(`${longRuns} straight runs longer than 9 tiles`);

  // Chokepoints
  const aps = articulationPoints(grid);
  const chokes = aps.filter((a) => a.cutOff >= 6);
  const pockets = aps.filter((a) => a.cutOff > 0 && a.cutOff < 6);
  if (chokes.length > 0) issues.push(`${chokes.length} chokepoint tile(s) cut off ≥6 tiles: ${chokes.slice(0, 6).map((c) => c.x + ',' + c.y).join(' ')}`);
  if (pockets.length > 0) issues.push(`${pockets.length} small pocket(s) behind a single tile: ${pockets.slice(0, 6).map((c) => c.x + ',' + c.y).join(' ')}`);

  // Objective exposure: how many tiles within 6 tiles have line of sight to the centre
  let exposed = 0;
  let within = 0;
  for (let r = 0; r < GRID_HEIGHT; r++) {
    for (let c = 0; c < GRID_WIDTH; c++) {
      if (!WALKABLE(grid[r][c])) continue;
      if (Math.hypot(c - CENTRAL_CORE_TILE.x, r - CENTRAL_CORE_TILE.y) > 6) continue;
      within++;
      if (lineOfSight(grid, { x: c, y: r }, CENTRAL_CORE_TILE)) exposed++;
    }
  }

  // Jump pads
  const pads = (map.jumpPads || []).map((p) => {
    const land = p.targetTile;
    const nearWall = DIRS.some(([dx, dy]) => inBounds(land.x + dx, land.y + dy) && grid[land.y + dy][land.x + dx] === 1);
    return { pad: p.tile, land, exposedToCentre: lineOfSight(grid, land, CENTRAL_CORE_TILE), nearWall };
  });

  return {
    map: mapId,
    name: map.name,
    tiles: { floor, bush, wall, crate, openRatio: +(walkable / (GRID_WIDTH * GRID_HEIGHT)).toFixed(2) },
    coverDensity: +(covered / Math.max(1, walkable)).toFixed(2),
    spawns: spawnStats,
    minExits,
    travelSpread,
    longestSightline: run,
    centralSightline: midRun,
    longRuns,
    chokepoints: chokes.length,
    pockets: pockets.length,
    centreExposure: +(exposed / Math.max(1, within)).toFixed(2),
    jumpPads: pads,
    issues,
  };
}

const jsonIdx = process.argv.indexOf('--json');
const results = MAP_ORDER.map(audit);
for (const r of results) {
  console.log(`\n== ${r.name} (${r.map}) ==`);
  console.log(`  open floor ${Math.round(r.tiles.openRatio * 100)}%  cover ${Math.round(r.coverDensity * 100)}%  ` +
    `longest sightline ${r.longestSightline.len} tiles (${r.longestSightline.kind})  central ${r.centralSightline.len} (${r.centralSightline.kind})  runs>9: ${r.longRuns}  chokepoints ${r.chokepoints}  pockets ${r.pockets}`);
  console.log(`  spawn exits (min) ${r.minExits}  travel spread ${r.travelSpread}  centre exposure ${Math.round(r.centreExposure * 100)}%`);
  console.log(`  jump pads ${r.jumpPads.length}`);
  console.log(r.issues.length ? '  ISSUES:\n' + r.issues.map((i) => '   - ' + i).join('\n') : '  no rule violations');
}
if (jsonIdx > -1 && process.argv[jsonIdx + 1]) {
  writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(results, null, 2));
  console.log('\nwrote ' + process.argv[jsonIdx + 1]);
}
void TILE_SIZE;
