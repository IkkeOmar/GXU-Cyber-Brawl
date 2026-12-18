// Shared helpers for the simulation test files: bundle the TypeScript sim once with esbuild.
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
let cached = null;

export async function loadSim() {
  if (cached) return cached;
  const esbuild = await import('esbuild');
  const out = path.join(os.tmpdir(), 'gxu-sim-tests-' + process.pid + '.mjs');
  await esbuild.build({
    stdin: {
      contents: [
        "export { Simulation, FIXED_DT } from './src/core/Simulation.ts';",
        "export { BotManager } from './src/ai/BotManager.ts';",
        "export { CLASS_ORDER, CLASSES } from './src/data/classes.ts';",
        "export { GADGETS_BY_CLASS, GADGETS, DEFAULT_GADGET_BY_CLASS } from './src/data/gadgets.ts';",
        "export { MAPS, MAP_ORDER, TILE_SIZE } from './src/data/maps.ts';",
      ].join('\n'),
      resolveDir: PROJECT_ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  cached = await import(pathToFileURL(out).href);
  return cached;
}

export function neutralInput(overrides = {}) {
  return {
    moveX: 0,
    moveY: 0,
    aimX: 0,
    aimY: -1,
    aimAngle: -Math.PI * 0.5,
    isAiming: false,
    attackPressed: false,
    attackJustPressed: false,
    superPressed: false,
    superJustPressed: false,
    flashJustPressed: false,
    gadgetJustPressed: false,
    interactPressed: false,
    interactJustPressed: false,
    autoAim: false,
    ...overrides,
  };
}

export function startMatch(mod, overrides = {}) {
  const sim = new mod.Simulation();
  sim.startMatch({
    playerClassId: 'brawler',
    playerGadgetId: 'brawler_grapple',
    teamSize: 3,
    mapId: 'cavern',
    mode: 'core_grab',
    difficulty: 'normal',
    botComp: 'balanced',
    ...overrides,
  });
  return sim;
}

/** Jumps straight to the playing phase with spawn shields off. */
export function skipCountdown(sim) {
  sim.state.phase = 'playing';
  sim.state.countdownTimer = 0;
  for (const b of sim.state.brawlers) {
    b.spawnProtectTimer = 0;
    b.spawnShieldTimer = 0;
  }
  return sim;
}

export function step(mod, sim, ticks, input = neutralInput()) {
  for (let i = 0; i < ticks; i++) sim.step(mod.FIXED_DT, input);
}

/** Small deterministic PRNG for input logs (independent of the sim's own RNG). */
export function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
