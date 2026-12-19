#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const TICK = 1 / 60;

async function bundle() {
  const esbuild = await import('esbuild');
  const entry = path.join(os.tmpdir(), 'ai-debug-entry-' + process.pid + '.ts');
  fs.writeFileSync(entry, [
    "export { Simulation, FIXED_DT } from '" + path.join(ROOT, 'src/core/Simulation.ts') + "';",
    "export { BotManager } from '" + path.join(ROOT, 'src/ai/BotManager.ts') + "';",
  ].join('\n'));
  const out = path.join(os.tmpdir(), 'ai-debug-bundle-' + process.pid + '.mjs');
  await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
  return out;
}

const mod = await import(pathToFileURL(await bundle()).href);
const sim = new mod.Simulation();
const bm = new mod.BotManager();
sim.startMatch({ playerClassId: 'brawler', playerGadgetId: 'brawler_grapple', teamSize: 3, mapId: 'cavern', mode: 'core_grab', difficulty: 'normal', botComp: 'balanced', seed: 1000 });
for (const b of sim.state.brawlers) b.isPlayer = false;
bm.reset(sim);

const prev = new Map();
const reasons = { toNull_dead: 0, toNull_notVisible: 0, toNull_other: 0, toOther: 0, same: 0 };
const nullStreak = new Map();
const fireLag = [];
let ticks = 0;
while (sim.state.phase !== 'gameover' && ticks < 12000) {
  const inputs = bm.update(sim, mod.FIXED_DT);
  const neutral = { moveX: 0, moveY: 0, aimX: 0, aimY: -1, aimAngle: -Math.PI / 2, isAiming: false, attackPressed: false, attackJustPressed: false, superPressed: false, superJustPressed: false, flashJustPressed: false, gadgetJustPressed: false, interactPressed: false, interactJustPressed: false, autoAim: false };
  sim.step(mod.FIXED_DT, neutral, inputs);
  ticks++;
  if (sim.state.phase !== 'playing') continue;
  const byId = new Map(sim.state.brawlers.map((b) => [b.id, b]));
  for (const b of sim.state.brawlers) {
    const tid = b.aiDebug?.targetId ?? null;
    const p = prev.get(b.id) ?? { tid: null, at: ticks, fired: false };
    if (tid !== p.tid) {
      if (p.tid === null) { /* acquire */ }
      else if (tid === null) {
        const old = byId.get(p.tid);
        if (!old || !old.alive) reasons.toNull_dead++;
        else if (Math.hypot(old.x - b.x, old.y - b.y) > 10 * 48) reasons.toNull_notVisible++;
        else reasons.toNull_other++;
      } else reasons.toOther++;
      prev.set(b.id, { tid, at: ticks, fired: false });
    } else if (tid && !p.fired) {
      const inp = inputs.get(b.id);
      if (inp && inp.attackPressed) { p.fired = true; fireLag.push((ticks - p.at) * TICK); }
    }
    if (tid === null) nullStreak.set(b.id, (nullStreak.get(b.id) ?? 0) + 1); else nullStreak.set(b.id, 0);
  }
}
const stats = (a) => { const s = [...a].sort((x, y) => x - y); return { n: s.length, mean: s.reduce((x, y) => x + y, 0) / Math.max(1, s.length), p50: s[Math.floor(s.length / 2)], p90: s[Math.floor(s.length * 0.9)] }; };
console.log('ticks', ticks, 'minutes', (ticks * TICK / 60).toFixed(2));
console.log('switch reasons', reasons);
console.log('fire lag after acquisition', stats(fireLag));
console.log('null streak max per bot', [...nullStreak.entries()].map(([k, v]) => k + ':' + v).join(' '));
