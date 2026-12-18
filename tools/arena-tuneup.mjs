#!/usr/bin/env node
/**
 * Arena tune-up experiment — validates a map change with the balance simulator instead of taste.
 *
 * Runs the same seeded matches twice per map: once with the current grid, once with the proposed
 * "centre-row cover" variant (the two mid-row bushes flanking the core become destructible crates),
 * and reports win-rate and match-length deltas per map and per class.
 *
 *   node tools/arena-tuneup.mjs [--matches 48] [--workers 4] [--modes core_grab,bounty] [--json out.json]
 *
 * The variant is applied at runtime by mutating the exported MAPS grid; no source file is changed.
 * Acceptance gate (docs/research/arena-audit.md): every class stays inside 47.5–52.3% win rate,
 * blue/red stays within 3 points of 50%, match length moves < 10%, zero stuck bots, zero NaNs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const MATCHES = Number(opt('matches', '48'));
const WORKERS = Number(opt('workers', String(Math.min(4, Math.max(1, os.cpus().length)))));
const MODES = opt('modes', 'core_grab,bounty').split(',');
const JSON_OUT = opt('json', '');
const CLASSES = ['brawler', 'mech', 'medic', 'assassin', 'hunter', 'hazard', 'jester', 'glitcher'];
const MAPS = ['cavern', 'void', 'foundry', 'nexus'];
const CENTER_ROW = 16;
const CRATE_COLS = [7, 13];

async function bundle() {
  const esbuild = await import('esbuild');
  const entry = path.join(os.tmpdir(), 'tuneup-entry-' + process.pid + '.ts');
  fs.writeFileSync(entry, [
    "export { Simulation, FIXED_DT } from '" + path.join(ROOT, 'src/core/Simulation.ts') + "';",
    "export { BotManager } from '" + path.join(ROOT, 'src/ai/BotManager.ts') + "';",
    "export { MAPS } from '" + path.join(ROOT, 'src/data/maps.ts') + "';",
    "export { DEFAULT_GADGET_BY_CLASS } from '" + path.join(ROOT, 'src/data/gadgets.ts') + "';",
  ].join('\n'));
  const out = path.join(os.tmpdir(), 'tuneup-bundle-' + process.pid + '.mjs');
  await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return out;
}

function applyVariant(mod) {
  for (const id of MAPS) {
    const grid = mod.MAPS[id].grid;
    for (const c of CRATE_COLS) grid[CENTER_ROW][c] = 2;
  }
}

function runMatch(mod, job) {
  const sim = new mod.Simulation();
  const bm = new mod.BotManager();
  const config = {
    playerClassId: job.classId,
    playerGadgetId: job.gadgetId,
    teamSize: 3,
    mapId: job.mapId,
    mode: job.mode,
    difficulty: 'normal',
    botComp: 'random',
    seed: job.seed,
  };
  let ticks = 0;
  let stuck = 0;
  let nan = 0;
  let crash = null;
  const stuckTrack = new Map();
  try {
    sim.startMatch(config);
    for (const b of sim.state.brawlers) b.isPlayer = false;
    bm.reset(sim);
    const maxTicks = 18000;
    while (sim.state.phase !== 'gameover' && ticks < maxTicks) {
      const inputs = bm.update(sim, mod.FIXED_DT);
      const first = inputs.get('player') || inputs.values().next().value;
      sim.step(mod.FIXED_DT, first, inputs);
      ticks++;
      if (ticks % 30 === 0) {
        for (const b of sim.state.brawlers) {
          if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.hp)) nan++;
        }
      }
      if (sim.state.phase === 'playing') {
        for (const b of sim.state.brawlers) {
          let tr = stuckTrack.get(b.id);
          if (!tr) { tr = { ax: b.x, ay: b.y, wish: 0, reported: false }; stuckTrack.set(b.id, tr); }
          const inp = inputs.get(b.id);
          if (!b.alive || b.stunTimer > 0 || (b.jumpAirTimer ?? 0) > 0 || !inp) { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; continue; }
          if (Math.hypot(inp.moveX, inp.moveY) > 0.25) {
            tr.wish++;
            if (Math.hypot(b.x - tr.ax, b.y - tr.ay) >= 14) { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; }
            else if (tr.wish >= 120 && !tr.reported) { tr.reported = true; stuck++; }
          } else { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; }
        }
      }
    }
  } catch (err) {
    crash = String(err && err.message ? err.message : err);
  }
  return {
    variant: job.variant, mapId: job.mapId, mode: job.mode, classId: job.classId, seed: job.seed,
    winner: sim.state.winner || 'draw', duration: sim.state.elapsed, ticks, stuck, nan, crash,
    playerWon: sim.state.winner === 'blue',
  };
}

if (!isMainThread) {
  const { bundlePath, jobs } = workerData;
  const mod = await import(pathToFileURL(bundlePath).href);
  for (const j of jobs) {
    if (j.variant === 'crates') applyVariant(mod);
    parentPort.postMessage(runMatch(mod, j));
  }
} else {
  const bundlePath = await bundle();
  const mod = await import(pathToFileURL(bundlePath).href);
  const jobs = [];
  for (const variant of ['base', 'crates']) {
    for (const mapId of MAPS) {
      for (const mode of MODES) {
        for (let i = 0; i < MATCHES; i++) {
          const classId = CLASSES[i % CLASSES.length];
          jobs.push({ variant, mapId, mode, classId, seed: 5000 + i * 13, gadgetId: mod.DEFAULT_GADGET_BY_CLASS[classId] });
        }
      }
    }
  }
  const buckets = Array.from({ length: WORKERS }, () => []);
  jobs.forEach((j, i) => buckets[i % WORKERS].push(j));
  const t0 = Date.now();
  const results = [];
  await Promise.all(buckets.map((workerJobs) => new Promise((res, rej) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { bundlePath, jobs: workerJobs } });
    w.on('message', (m) => results.push(m));
    w.on('error', rej);
    w.on('exit', (code) => (code === 0 ? res() : rej(new Error('worker exit ' + code))));
  })));
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const summarize = (rows) => {
    const n = rows.length || 1;
    const byClass = {};
    for (const r of rows) {
      const c = byClass[r.classId] || (byClass[r.classId] = { n: 0, w: 0 });
      c.n++;
      if (r.playerWon) c.w++;
    }
    return {
      matches: rows.length,
      blueWinRate: rows.filter((r) => r.playerWon).length / n,
      avgDuration: rows.reduce((a, r) => a + r.duration, 0) / n,
      stuck: rows.reduce((a, r) => a + r.stuck, 0),
      nan: rows.reduce((a, r) => a + r.nan, 0),
      crashes: rows.filter((r) => r.crash).length,
      classWinRates: Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, v.w / v.n])),
    };
  };
  const report = { when: new Date().toISOString(), matchesPerCell: MATCHES, elapsedSec: Number(elapsed), variants: {} };
  for (const variant of ['base', 'crates']) {
    report.variants[variant] = {};
    for (const mapId of MAPS) {
      report.variants[variant][mapId] = summarize(results.filter((r) => r.variant === variant && r.mapId === mapId));
    }
  }
  console.log('\n=== Arena tune-up: centre-row crates (' + jobs.length + ' matches in ' + elapsed + 's) ===');
  for (const mapId of MAPS) {
    const b = report.variants.base[mapId];
    const c = report.variants.crates[mapId];
    const minB = Math.min(...Object.values(b.classWinRates));
    const maxB = Math.max(...Object.values(b.classWinRates));
    const minC = Math.min(...Object.values(c.classWinRates));
    const maxC = Math.max(...Object.values(c.classWinRates));
    const dLen = (c.avgDuration - b.avgDuration) / Math.max(1, b.avgDuration);
    console.log('\n' + mapId);
    console.log('  base  : blue ' + (b.blueWinRate * 100).toFixed(1) + '%  class band ' + (minB * 100).toFixed(1) + '–' + (maxB * 100).toFixed(1) + '%  ' + b.avgDuration.toFixed(0) + 's  stuck ' + b.stuck + '  nan ' + b.nan + '  crashes ' + b.crashes);
    console.log('  crates: blue ' + (c.blueWinRate * 100).toFixed(1) + '%  class band ' + (minC * 100).toFixed(1) + '–' + (maxC * 100).toFixed(1) + '%  ' + c.avgDuration.toFixed(0) + 's  stuck ' + c.stuck + '  nan ' + c.nan + '  crashes ' + c.crashes);
    console.log('  delta : blue ' + ((c.blueWinRate - b.blueWinRate) * 100).toFixed(1) + ' pp, length ' + (dLen * 100).toFixed(1) + '%');
  }
  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2));
    console.log('\nwrote ' + JSON_OUT);
  }
}
