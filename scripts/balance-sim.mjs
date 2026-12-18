#!/usr/bin/env node
/**
 * Headless AI-vs-AI balance & stability simulator for GXU Cyber-Brawl.
 *
 * Bundles Simulation + BotManager on the fly using esbuild (from node_modules)
 * and executes matches in parallel across Node worker threads.
 *
 * Usage:
 *   node scripts/balance-sim.mjs [options]
 *
 * Options:
 *   --matches <n>       Total matches to simulate (default: 192)
 *   --modes <list>      Comma-separated modes (default: core_grab,bounty)
 *   --maps <list>       Comma-separated maps (default: cavern,void,foundry,nexus)
 *   --team-size <1|2|3> Team size per side (default: 3)
 *   --difficulty <d>    Bot difficulty: easy|normal|hard|mixed (default: normal)
 *   --comp <c>          Bot comp: random|balanced|mixed (default: random)
 *   --workers <n>       Worker threads (default: min(4, cpu count))
 *   --json              Print raw JSON summary after table output
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

function parseArgs(argv) {
  const opts = {
    matches: 192,
    modes: ['core_grab', 'bounty'],
    maps: ['cavern', 'void', 'foundry', 'nexus'],
    teamSize: 3,
    difficulty: 'normal',
    comp: 'random',
    workers: Math.min(4, Math.max(1, os.cpus().length)),
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--matches' && next) {
      opts.matches = Math.max(1, Number.parseInt(next, 10) || 192);
      i++;
    } else if (arg === '--modes' && next) {
      opts.modes = next.split(',').map((s) => s.trim()).filter(Boolean);
      i++;
    } else if (arg === '--maps' && next) {
      opts.maps = next.split(',').map((s) => s.trim()).filter(Boolean);
      i++;
    } else if (arg === '--team-size' && next) {
      opts.teamSize = next === 'mixed'
        ? 'mixed'
        : Math.min(3, Math.max(1, Number.parseInt(next, 10) || 3));
      i++;
    } else if (arg === '--difficulty' && next) {
      opts.difficulty = next;
      i++;
    } else if (arg === '--comp' && next) {
      opts.comp = next;
      i++;
    } else if (arg === '--workers' && next) {
      opts.workers = Math.max(1, Number.parseInt(next, 10) || 1);
      i++;
    } else if (arg === '--json') {
      opts.json = true;
    }
  }
  return opts;
}

function checkFinite(val) {
  return typeof val === 'number' && Number.isFinite(val);
}

function findNaNs(state) {
  const issues = [];
  if (!checkFinite(state.elapsed)) issues.push('state.elapsed');
  if (!checkFinite(state.matchTimeRemaining)) issues.push('state.matchTimeRemaining');
  if (!checkFinite(state.blueScore)) issues.push('state.blueScore');
  if (!checkFinite(state.redScore)) issues.push('state.redScore');
  if (!checkFinite(state.blueCountdownTimer)) issues.push('state.blueCountdownTimer');
  if (!checkFinite(state.redCountdownTimer)) issues.push('state.redCountdownTimer');
  if (state.controlZone) {
    if (!checkFinite(state.controlZone.blueProgress)) issues.push('controlZone.blueProgress');
    if (!checkFinite(state.controlZone.redProgress)) issues.push('controlZone.redProgress');
  }

  for (const b of state.brawlers) {
    const fields = ['x', 'y', 'vx', 'vy', 'hp', 'ammo', 'superCharge', 'aimAngle', 'shieldHp'];
    for (const f of fields) {
      if (!checkFinite(b[f])) {
        issues.push(`brawler(${b.id}/${b.classId}).${f}=${b[f]}`);
      }
    }
  }
  for (const p of state.projectiles) {
    if (!checkFinite(p.x) || !checkFinite(p.y) || !checkFinite(p.vx) || !checkFinite(p.vy)) {
      issues.push(`proj(${p.kind}).xyv`);
      break;
    }
  }
  return issues;
}

async function runSingleMatch(mod, job) {
  const sim = new mod.Simulation();
  const bm = new mod.BotManager();

  const activeHealById = new Map();
  const totalHealById = new Map();

  // Wrap applyHeal to measure healing even if BrawlerState.healingDone is absent
  const origApplyHeal = sim.applyHeal.bind(sim);
  sim.applyHeal = (target, amount, healer, chargeSuper = false) => {
    const actual = origApplyHeal(target, amount, healer, chargeSuper);
    if (actual > 0 && healer) {
      totalHealById.set(healer.id, (totalHealById.get(healer.id) ?? 0) + actual);
      if (healer.id !== target.id || chargeSuper) {
        activeHealById.set(healer.id, (activeHealById.get(healer.id) ?? 0) + actual);
      }
    }
    return actual;
  };

  const config = {
    playerClassId: job.playerClassId,
    playerGadgetId: job.playerGadgetId,
    teamSize: job.teamSize,
    mapId: job.mapId,
    mode: job.mode,
    difficulty: job.difficulty,
    botComp: job.botComp,
    seed: job.seed,
  };

  const nanErrors = [];
  const stuckEvents = [];
  let crash = null;
  let ticks = 0;
  // 500s Dead Circuit / 400s horde / 300s PvP safety caps
  let maxTicks = 18000;
  let simMsTotal = 0;
  let aiMsTotal = 0;
  let peakHeapBytes = process.memoryUsage().heapUsed;

  try {
    sim.startMatch(config);
    for (const b of sim.state.brawlers) {
      b.isPlayer = false;
    }
    bm.reset(sim);

    const tileSize = mod.MAPS[job.mapId]?.tileSize ?? 48;
    const stuckTrack = new Map();
    for (const b of sim.state.brawlers) {
      stuckTrack.set(b.id, {
        anchorX: b.x,
        anchorY: b.y,
        moveWishTicks: 0,
        reportedForWindow: false,
      });
    }

    // 500s Dead Circuit / 400s horde / 300s PvP safety caps
    maxTicks = job.mode === 'outbreak' ? 30000 : job.mode === 'horde' ? 24000 : 18000;
    while (sim.state.phase !== 'gameover' && ticks < maxTicks) {
      const tAi0 = performance.now();
      const inputs = bm.update(sim, mod.FIXED_DT);
      const tAi1 = performance.now();
      aiMsTotal += tAi1 - tAi0;

      const firstInput = inputs.get('player') ?? {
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
        autoAim: false,
      };
      const tSim0 = performance.now();
      sim.step(mod.FIXED_DT, firstInput, inputs);
      simMsTotal += performance.now() - tSim0;
      ticks++;

      if (ticks % 300 === 0) {
        const h = process.memoryUsage().heapUsed;
        if (h > peakHeapBytes) peakHeapBytes = h;
      }

      if (sim.state.phase === 'playing') {
        for (const b of sim.state.brawlers) {
          let tracker = stuckTrack.get(b.id);
          if (!tracker) {
            tracker = {
              anchorX: b.x,
              anchorY: b.y,
              moveWishTicks: 0,
              reportedForWindow: false,
            };
            stuckTrack.set(b.id, tracker);
          }
          const airborne = (b.jumpAirTimer ?? 0) > 0;
          if (!b.alive || b.stunTimer > 0 || airborne) {
            tracker.anchorX = b.x;
            tracker.anchorY = b.y;
            tracker.moveWishTicks = 0;
            tracker.reportedForWindow = false;
            continue;
          }

          const inp = inputs.get(b.id);
          const wishMag = inp ? Math.hypot(inp.moveX, inp.moveY) : 0;
          if (wishMag > 0.25) {
            tracker.moveWishTicks++;
            const moved = Math.hypot(b.x - tracker.anchorX, b.y - tracker.anchorY);
            if (moved >= 14) {
              tracker.anchorX = b.x;
              tracker.anchorY = b.y;
              tracker.moveWishTicks = 0;
              tracker.reportedForWindow = false;
            } else if (tracker.moveWishTicks >= 120 && !tracker.reportedForWindow) {
              // Bot wanted to move for >= 2.0s continuously and displaced < 14px
              tracker.reportedForWindow = true;
              stuckEvents.push({
                classId: b.classId,
                mapId: job.mapId,
                mode: job.mode,
                col: Math.floor(b.x / tileSize),
                row: Math.floor(b.y / tileSize),
                intent: b.aiDebug?.intent ?? 'unknown',
                activeNode: b.aiDebug?.activeNode ?? 'unknown',
                elapsed: Number(sim.state.elapsed.toFixed(1)),
              });
            }
          } else {
            tracker.anchorX = b.x;
            tracker.anchorY = b.y;
            tracker.moveWishTicks = 0;
            tracker.reportedForWindow = false;
          }
        }
      }

      if (ticks % 30 === 0 || sim.state.phase === 'gameover') {
        const nans = findNaNs(sim.state);
        if (nans.length > 0 && nanErrors.length < 5) {
          nanErrors.push({ tick: ticks, fields: nans });
        }
      }
    }
  } catch (err) {
    crash = {
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : '',
      tick: ticks,
      config,
    };
  }

  const brawlers = sim.state.brawlers
    .filter((b) => !b.isZombie)
    .map((b) => ({
      id: b.id,
      team: b.team,
      classId: b.classId,
      gadgetId: b.gadgetId,
      kills: b.kills,
      deaths: b.deaths,
      assists: b.assists ?? 0,
      damageDealt: b.damageDealt ?? 0,
      healingDone: Math.max(b.healingDone ?? 0, activeHealById.get(b.id) ?? 0),
      totalHeal: totalHealById.get(b.id) ?? 0,
      objectiveScore: b.objectiveScore ?? 0,
    }));

  return {
    mode: job.mode,
    mapId: job.mapId,
    teamSize: job.teamSize,
    difficulty: job.difficulty,
    winner: sim.state.winner ?? 'draw',
    endReason: sim.state.endReason || (ticks >= maxTicks ? 'tick_cap' : 'unknown'),
    durationSec: sim.state.elapsed,
    ticks,
    simMsTotal,
    aiMsTotal,
    peakHeapMB: peakHeapBytes / (1024 * 1024),
    timedOut: ticks >= maxTicks && sim.state.phase !== 'gameover',
    outbreakRound: sim.state.outbreak?.round ?? 0,
    outbreakDowns: sim.state.outbreak?.downsThisRun ?? 0,
    outbreakRevives: sim.state.outbreak?.revivesThisRun ?? 0,
    outbreakSalvage: sim.state.outbreak?.salvageEarned ?? 0,
    outbreakWiped: sim.state.outbreak?.squadWiped ?? false,
    hordeWave: sim.state.horde?.wave ?? 0,
    hordeScore: sim.state.horde?.score ?? 0,
    sectorProgress: sim.state.horde?.sectorProgress ?? 0,
    brawlers,
    nanErrors,
    stuckEvents,
    crash,
  };
}

if (!isMainThread) {
  const { bundlePath, jobs } = workerData;
  const mod = await import(pathToFileURL(bundlePath).href);
  const results = [];
  for (let i = 0; i < jobs.length; i++) {
    results.push(await runSingleMatch(mod, jobs[i]));
    if ((i + 1) % 8 === 0) {
      parentPort.postMessage({ type: 'progress', count: 8 });
    }
  }
  const rem = jobs.length % 8;
  if (rem > 0) {
    parentPort.postMessage({ type: 'progress', count: rem });
  }
  parentPort.postMessage({ type: 'done', results });
} else {
  const opts = parseArgs(process.argv.slice(2));
  const esbuild = await import('esbuild');

  const bundleResult = await esbuild.build({
    stdin: {
      contents: `
        export { Simulation, FIXED_DT } from './src/core/Simulation.ts';
        export { BotManager } from './src/ai/BotManager.ts';
        export { CLASS_ORDER, CLASSES } from './src/data/classes.ts';
        export { GADGETS_BY_CLASS, GADGETS } from './src/data/gadgets.ts';
        export { MAPS } from './src/data/maps.ts';
      `,
      resolveDir: PROJECT_ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    write: false,
    logLevel: 'silent',
  });

  const tmpBundle = path.join(
    os.tmpdir(),
    `gxu-balance-sim-${process.pid}-${Date.now()}.mjs`
  );
  fs.writeFileSync(tmpBundle, bundleResult.outputFiles[0].text, 'utf8');

  try {
    const mod = await import(pathToFileURL(tmpBundle).href);
    const { CLASS_ORDER, GADGETS_BY_CLASS } = mod;

    // Build balanced schedule covering all 8 classes, 24 gadgets, maps, and modes
    const classGadgetCombos = [];
    for (const c of CLASS_ORDER) {
      for (const g of GADGETS_BY_CLASS[c]) {
        classGadgetCombos.push({ classId: c, gadgetId: g });
      }
    }

    const difficulties =
      opts.difficulty === 'mixed' ? ['easy', 'normal', 'hard'] : [opts.difficulty];
    const teamSizes = opts.teamSize === 'mixed' ? [1, 2, 3] : [opts.teamSize];
    const comps = opts.comp === 'mixed' ? ['random', 'balanced'] : [opts.comp];

    const jobs = [];
    for (let i = 0; i < opts.matches; i++) {
      const mode = opts.modes[i % opts.modes.length];
      const mapId = opts.maps[Math.floor(i / opts.modes.length) % opts.maps.length];
      const combo =
        classGadgetCombos[
          Math.floor(i / (opts.modes.length * opts.maps.length)) % classGadgetCombos.length
        ];
      jobs.push({
        playerClassId: combo.classId,
        playerGadgetId: combo.gadgetId,
        teamSize: teamSizes[Math.floor(i / difficulties.length) % teamSizes.length],
        mapId,
        mode,
        difficulty: difficulties[i % difficulties.length],
        botComp: comps[i % comps.length],
        seed: 1000 + i * 7,
      });
    }

    const tStart = Date.now();
    const numWorkers = Math.min(opts.workers, jobs.length);
    const buckets = Array.from({ length: numWorkers }, () => []);
    jobs.forEach((job, idx) => buckets[idx % numWorkers].push(job));

    let completed = 0;
    const allResults = await Promise.all(
      buckets.map(
        (workerJobs) =>
          new Promise((resolve, reject) => {
            const worker = new Worker(new URL(import.meta.url), {
              workerData: { bundlePath: tmpBundle, jobs: workerJobs },
            });
            worker.on('message', (msg) => {
              if (msg.type === 'progress') {
                completed += msg.count;
                if (!opts.json) {
                  process.stderr.write(`\rSimulating matches: ${completed}/${jobs.length}`);
                }
              } else if (msg.type === 'done') {
                resolve(msg.results);
              }
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
            });
          })
      )
    );
    if (!opts.json) process.stderr.write('\n');

    const results = allResults.flat();
    const elapsedSec = ((Date.now() - tStart) / 1000).toFixed(2);

    // Aggregate telemetry
    const classStats = {};
    for (const c of CLASS_ORDER) {
      classStats[c] = {
        classId: c,
        matches: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        nonMirrorWins: 0,
        nonMirrorLosses: 0,
        kills: 0,
        deaths: 0,
        damage: 0,
        heal: 0,
        totalHeal: 0,
      };
    }

    const gadgetStats = {};
    const modeStats = {};
    const mapStats = {};
    const crashes = [];
    const nanList = [];
    const stuckList = [];
    let timeouts = 0;
    let totalTicks = 0;
    let totalSimMs = 0;
    let totalAiMs = 0;
    let maxWorkerHeapMB = 0;

    for (const r of results) {
      if (r.crash) crashes.push(r.crash);
      if (r.nanErrors.length > 0) nanList.push(...r.nanErrors);
      if (r.stuckEvents.length > 0) stuckList.push(...r.stuckEvents);
      if (r.timedOut) timeouts++;
      totalTicks += r.ticks;
      totalSimMs += r.simMsTotal;
      totalAiMs += r.aiMsTotal;
      if (r.peakHeapMB > maxWorkerHeapMB) maxWorkerHeapMB = r.peakHeapMB;

      const ms = (modeStats[r.mode] ??= {
        mode: r.mode,
        matches: 0,
        blueWins: 0,
        redWins: 0,
        draws: 0,
        totalDuration: 0,
      });
      ms.matches++;
      if (r.winner === 'blue') ms.blueWins++;
      else if (r.winner === 'red') ms.redWins++;
      else ms.draws++;
      ms.totalDuration += r.durationSec;

      const mps = (mapStats[r.mapId] ??= {
        mapId: r.mapId,
        matches: 0,
        blueWins: 0,
        redWins: 0,
        draws: 0,
        totalDuration: 0,
        stuckCount: 0,
      });
      mps.matches++;
      if (r.winner === 'blue') mps.blueWins++;
      else if (r.winner === 'red') mps.redWins++;
      else mps.draws++;
      mps.totalDuration += r.durationSec;
      mps.stuckCount += r.stuckEvents.length;

      const blueClasses = new Set(
        r.brawlers.filter((b) => b.team === 'blue').map((b) => b.classId)
      );
      const redClasses = new Set(
        r.brawlers.filter((b) => b.team === 'red').map((b) => b.classId)
      );
      const isPvP = r.mode !== 'horde' && r.mode !== 'outbreak';

      for (const b of r.brawlers) {
        if (!isPvP) continue;
        const cs = classStats[b.classId];
        if (!cs) continue;
        cs.matches++;
        cs.kills += b.kills;
        cs.deaths += b.deaths;
        cs.damage += b.damageDealt;
        cs.heal += b.healingDone;
        cs.totalHeal += b.totalHeal;

        const isMirror = blueClasses.has(b.classId) && redClasses.has(b.classId);
        if (r.winner === 'draw') {
          cs.draws++;
        } else if (r.winner === b.team) {
          cs.wins++;
          if (!isMirror) cs.nonMirrorWins++;
        } else {
          cs.losses++;
          if (!isMirror) cs.nonMirrorLosses++;
        }

        const gs = (gadgetStats[b.gadgetId] ??= {
          gadgetId: b.gadgetId,
          classId: b.classId,
          matches: 0,
          wins: 0,
          losses: 0,
          draws: 0,
          damage: 0,
          heal: 0,
        });
        gs.matches++;
        gs.damage += b.damageDealt;
        gs.heal += b.healingDone;
        if (r.winner === 'draw') gs.draws++;
        else if (r.winner === b.team) gs.wins++;
        else gs.losses++;
      }
    }

    // Group stuck hotspots by map + tile
    const stuckHotspots = new Map();
    for (const ev of stuckList) {
      const key = `${ev.mapId}@(${ev.col},${ev.row})[${ev.intent}]`;
      stuckHotspots.set(key, (stuckHotspots.get(key) ?? 0) + 1);
    }
    const topHotspots = [...stuckHotspots.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);

    console.log(
      `\n=== GXU CYBER-BRAWL BALANCE SIM (${results.length} matches in ${elapsedSec}s, ${numWorkers} workers) ===`
    );
    console.log(
      `TeamSize: ${opts.teamSize === 'mixed' ? 'mixed(1..3)' : `${opts.teamSize}v${opts.teamSize}`} | Modes: ${opts.modes.join(',')} | Maps: ${opts.maps.join(',')} | Diff: ${opts.difficulty} | Comp: ${opts.comp}`
    );
    const avgSimMsPerTick = totalTicks > 0 ? (totalSimMs / totalTicks).toFixed(4) : '0';
    const avgAiMsPerTick = totalTicks > 0 ? (totalAiMs / totalTicks).toFixed(4) : '0';
    console.log(
      `Stability: Crashes=${crashes.length}, NaNs=${nanList.length}, Timeouts=${timeouts}, StuckEvents=${stuckList.length}`
    );
    console.log(
      `Perf: Sim=${avgSimMsPerTick} ms/tick | AI=${avgAiMsPerTick} ms/tick | Total=${(Number(avgSimMsPerTick) + Number(avgAiMsPerTick)).toFixed(4)} ms/tick | PeakWorkerHeap=${maxWorkerHeapMB.toFixed(1)} MB`
    );

    console.log('\n--- CLASS SUMMARY ---');
    console.log(
      'Class'.padEnd(11) +
        'Apps'.padStart(6) +
        'Win%'.padStart(8) +
        'NonMir%'.padStart(9) +
        'K/D'.padStart(7) +
        'AvgK'.padStart(7) +
        'AvgD'.padStart(7) +
        'AvgDmg'.padStart(9) +
        'AvgHeal'.padStart(9)
    );
    for (const c of CLASS_ORDER) {
      const s = classStats[c];
      const dec = s.wins + s.losses;
      const wr = dec > 0 ? ((s.wins / dec) * 100).toFixed(1) : '0.0';
      const nmDec = s.nonMirrorWins + s.nonMirrorLosses;
      const nmWr = nmDec > 0 ? ((s.nonMirrorWins / nmDec) * 100).toFixed(1) : '0.0';
      const kd = s.deaths > 0 ? (s.kills / s.deaths).toFixed(2) : s.kills.toFixed(2);
      const avgK = s.matches > 0 ? (s.kills / s.matches).toFixed(2) : '0.00';
      const avgD = s.matches > 0 ? (s.deaths / s.matches).toFixed(2) : '0.00';
      const avgDmg = s.matches > 0 ? Math.round(s.damage / s.matches) : 0;
      const avgHeal = s.matches > 0 ? Math.round(s.heal / s.matches) : 0;
      console.log(
        c.padEnd(11) +
          String(s.matches).padStart(6) +
          `${wr}%`.padStart(8) +
          `${nmWr}%`.padStart(9) +
          kd.padStart(7) +
          avgK.padStart(7) +
          avgD.padStart(7) +
          String(avgDmg).padStart(9) +
          String(avgHeal).padStart(9)
      );
    }

    // Dead Circuit: survival length, downs and revives per difficulty
    const outbreakRuns = results.filter((r) => r.mode === 'outbreak' && !r.crash);
    if (outbreakRuns.length > 0) {
      console.log('\n--- DEAD CIRCUIT (outbreak) ---');
      for (const diff of ['easy', 'normal', 'hard']) {
        const rows = outbreakRuns.filter((r) => r.difficulty === diff);
        if (rows.length === 0) continue;
        const rounds = rows.map((r) => r.outbreakRound).sort((a, b) => a - b);
        const avg = rounds.reduce((a, b) => a + b, 0) / rounds.length;
        const med = rounds[Math.floor(rounds.length / 2)];
        const downs = rows.reduce((a, r) => a + r.outbreakDowns, 0) / rows.length;
        const revs = rows.reduce((a, r) => a + r.outbreakRevives, 0) / rows.length;
        const wipes = rows.filter((r) => r.outbreakWiped).length / rows.length;
        console.log(
          diff.padEnd(7) +
            ' runs ' + String(rows.length).padStart(3) +
            '  avg round ' + avg.toFixed(1) +
            '  median ' + med +
            '  min ' + rounds[0] +
            '  max ' + rounds[rounds.length - 1] +
            '  downs/run ' + downs.toFixed(1) +
            '  revives/run ' + revs.toFixed(1) +
            '  wiped ' + (wipes * 100).toFixed(0) + '%'
        );
      }
    }

    console.log('\n--- MODE & MAP SUMMARY ---');
    for (const ms of Object.values(modeStats)) {
      const avgDur = (ms.totalDuration / ms.matches).toFixed(1);
      if (ms.mode === 'horde') {
        const hordeRows = results.filter((r) => r.mode === 'horde');
        const avgWave = (
          hordeRows.reduce((s, r) => s + r.hordeWave, 0) / Math.max(1, hordeRows.length)
        ).toFixed(2);
        const avgSec = (
          hordeRows.reduce((s, r) => s + (r.sectorProgress ?? 0), 0) / Math.max(1, hordeRows.length)
        ).toFixed(0);
        console.log(
          `Mode ${ms.mode.padEnd(10)}: n=${ms.matches} | Clear=${ms.blueWins} Wipe=${ms.redWins} Cap=${ms.draws} | AvgWave=${avgWave}/5 | AvgSector=${avgSec}% | AvgDur=${avgDur}s`
        );
        for (const d of ['easy', 'normal', 'hard']) {
          const sub = hordeRows.filter((r) => r.difficulty === d);
          if (sub.length === 0) continue;
          const cl = sub.filter((r) => r.winner === 'blue').length;
          console.log(
            `  Horde diff=${d.padEnd(6)}: n=${sub.length} | Clear=${cl}/${sub.length} (${((cl / sub.length) * 100).toFixed(1)}%)`
          );
        }
        for (const ts of [1, 2, 3]) {
          const sub = hordeRows.filter((r) => r.teamSize === ts);
          if (sub.length === 0) continue;
          const cl = sub.filter((r) => r.winner === 'blue').length;
          console.log(
            `  Horde size=${ts}v${ts}   : n=${sub.length} | Clear=${cl}/${sub.length} (${((cl / sub.length) * 100).toFixed(1)}%)`
          );
        }
      } else {
        console.log(
          `Mode ${ms.mode.padEnd(10)}: n=${ms.matches} | Blue=${ms.blueWins} Red=${ms.redWins} Draw=${ms.draws} | AvgDur=${avgDur}s`
        );
      }
    }
    for (const mps of Object.values(mapStats)) {
      const avgDur = (mps.totalDuration / mps.matches).toFixed(1);
      console.log(
        `Map  ${mps.mapId.padEnd(10)}: n=${mps.matches} | Blue=${mps.blueWins} Red=${mps.redWins} Draw=${mps.draws} | AvgDur=${avgDur}s | Stuck=${mps.stuckCount}`
      );
    }

    console.log('\n--- GADGET WIN RATES ---');
    const sortedGadgets = Object.values(gadgetStats).sort((a, b) => {
      const wrA = a.wins / Math.max(1, a.wins + a.losses);
      const wrB = b.wins / Math.max(1, b.wins + b.losses);
      return wrB - wrA;
    });
    for (const gs of sortedGadgets) {
      const dec = gs.wins + gs.losses;
      const wr = dec > 0 ? ((gs.wins / dec) * 100).toFixed(1) : '0.0';
      const avgDmg = gs.matches > 0 ? Math.round(gs.damage / gs.matches) : 0;
      console.log(
        `${gs.gadgetId.padEnd(24)} (${gs.classId.padEnd(8)}) n=${String(gs.matches).padStart(3)} WR=${wr.padStart(5)}% AvgDmg=${avgDmg}`
      );
    }

    if (topHotspots.length > 0) {
      console.log('\n--- TOP STUCK-BOT HOTSPOTS (map@(col,row)[intent]) ---');
      for (const [k, count] of topHotspots) {
        console.log(`  ${count}x  ${k}`);
      }
    }
    if (crashes.length > 0) {
      console.log('\n--- CRASHES (first 3) ---');
      for (const cr of crashes.slice(0, 3)) {
        console.log(cr);
      }
    }
    if (nanList.length > 0) {
      console.log('\n--- NAN SAMPLES (first 5) ---');
      for (const n of nanList.slice(0, 5)) {
        console.log(n);
      }
    }

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            matches: results.length,
            elapsedSec: Number(elapsedSec),
            crashes: crashes.length,
            nans: nanList.length,
            timeouts,
            stuckEvents: stuckList.length,
            classStats,
            gadgetStats,
            modeStats,
            mapStats,
            topHotspots,
          },
          null,
          2
        )
      );
    }
  } finally {
    if (fs.existsSync(tmpBundle)) {
      fs.unlinkSync(tmpBundle);
    }
  }
}
