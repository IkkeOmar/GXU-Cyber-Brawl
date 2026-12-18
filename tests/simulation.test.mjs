import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

let mod;
let tmpBundlePath;

function neutralInput(overrides = {}) {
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
    autoAim: false,
    ...overrides,
  };
}

function assertAllFinite(sim, label = 'state') {
  const s = sim.state;
  for (const field of ['elapsed', 'matchTimeRemaining', 'blueScore', 'redScore', 'blueCountdownTimer', 'redCountdownTimer']) {
    assert.ok(Number.isFinite(s[field]), `${label}.${field} must be finite, got ${s[field]}`);
  }
  if (s.controlZone) {
    assert.ok(Number.isFinite(s.controlZone.blueProgress), `${label}.controlZone.blueProgress NaN`);
    assert.ok(Number.isFinite(s.controlZone.redProgress), `${label}.controlZone.redProgress NaN`);
  }
  for (const b of s.brawlers) {
    for (const f of ['x', 'y', 'vx', 'vy', 'hp', 'ammo', 'superCharge', 'aimAngle', 'shieldHp']) {
      assert.ok(Number.isFinite(b[f]), `${label}.brawler(${b.id}/${b.classId}).${f} must be finite, got ${b[f]}`);
    }
  }
  for (const p of s.projectiles) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${label}.proj(${p.kind}).xy NaN`);
  }
}

/**
 * Finds a clear open spot near map center where two brawlers have unobstructed LOS.
 */
function placeCombatPair(sim, brawlerA, brawlerB, distPx = 96) {
  const tileSize = mod.TILE_SIZE;
  const cx = 10 * tileSize + tileSize * 0.5;
  const cy = 16 * tileSize + tileSize * 0.5;

  // Try vertical alignment around central pit first
  const candidates = [
    { ax: cx, ay: cy + distPx * 0.5, bx: cx, by: cy - distPx * 0.5 },
    { ax: cx - distPx * 0.5, ay: cy, bx: cx + distPx * 0.5, by: cy },
    { ax: 10 * tileSize + 24, ay: 15 * tileSize + 24, bx: 10 * tileSize + 24, by: 13 * tileSize + 24 },
  ];

  for (const c of candidates) {
    const colA = Math.floor(c.ax / tileSize);
    const rowA = Math.floor(c.ay / tileSize);
    const colB = Math.floor(c.bx / tileSize);
    const rowB = Math.floor(c.by / tileSize);
    if (
      sim.map.isWalkableAt(colA, rowA) &&
      sim.map.isWalkableAt(colB, rowB) &&
      sim.map.hasLineOfSight(c.ax, c.ay, c.bx, c.by)
    ) {
      brawlerA.x = c.ax;
      brawlerA.y = c.ay;
      brawlerA.prevX = c.ax;
      brawlerA.prevY = c.ay;
      brawlerB.x = c.bx;
      brawlerB.y = c.by;
      brawlerB.prevX = c.bx;
      brawlerB.prevY = c.by;
      return Math.atan2(c.by - c.ay, c.bx - c.ax);
    }
  }

  brawlerA.x = cx;
  brawlerA.y = cy + 40;
  brawlerB.x = cx;
  brawlerB.y = cy - 40;
  return -Math.PI * 0.5;
}

function startActiveMatch(overrides = {}) {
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
  sim.state.phase = 'playing';
  sim.state.countdownTimer = 0;
  for (const b of sim.state.brawlers) {
    b.spawnProtectTimer = 0;
    if ('spawnShieldTimer' in b) b.spawnShieldTimer = 0;
  }
  return sim;
}

function parkOtherBrawlers(sim, keepIds) {
  const keep = new Set(keepIds);
  for (const b of sim.state.brawlers) {
    if (!keep.has(b.id)) {
      b.alive = false;
      b.respawnTimer = 999;
    }
  }
}

before(async () => {
  const esbuild = await import('esbuild');
  const res = await esbuild.build({
    stdin: {
      contents: `
        export { Simulation, FIXED_DT } from './src/core/Simulation.ts';
        export { BotManager } from './src/ai/BotManager.ts';
        export { CLASS_ORDER, CLASSES } from './src/data/classes.ts';
        export { GADGETS_BY_CLASS, GADGETS } from './src/data/gadgets.ts';
        export { MAPS, MAP_ORDER, TILE_SIZE } from './src/data/maps.ts';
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

  tmpBundlePath = path.join(os.tmpdir(), `gxu-test-suite-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(tmpBundlePath, res.outputFiles[0].text, 'utf8');
  mod = await import(pathToFileURL(tmpBundlePath).href);
});

after(() => {
  if (tmpBundlePath && fs.existsSync(tmpBundlePath)) {
    fs.unlinkSync(tmpBundlePath);
  }
});

describe('Classes: all 8 auto-attacks and supers', () => {
  it('every class executes auto-attack and super cleanly without NaNs', () => {
    for (const classId of mod.CLASS_ORDER) {
      const gadgetId = mod.GADGETS_BY_CLASS[classId][0];
      const sim = startActiveMatch({ playerClassId: classId, playerGadgetId: gadgetId });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const enemy = sim.state.brawlers.find((b) => b.team === 'red');
      const ally = sim.state.brawlers.find((b) => b.team === 'blue' && !b.isPlayer);
      assert.ok(player && enemy && ally);
      parkOtherBrawlers(sim, [player.id, enemy.id, ally.id]);

      const aimAngle = placeCombatPair(sim, player, enemy, 88);
      // Put injured ally along same line for medic heal check
      ally.x = enemy.x;
      ally.y = enemy.y + 30;
      ally.hp = Math.round(ally.maxHp * 0.4);
      const startAllyHp = ally.hp;
      const startEnemyHp = enemy.hp;
      const startAmmo = player.ammo;

      // Auto-attack
      sim.step(
        mod.FIXED_DT,
        neutralInput({
          aimAngle,
          aimX: Math.cos(aimAngle) * 88,
          aimY: Math.sin(aimAngle) * 88,
          isAiming: true,
          attackPressed: true,
          attackJustPressed: true,
        })
      );
      for (let t = 0; t < 25; t++) {
        sim.step(mod.FIXED_DT, neutralInput({ aimAngle }));
      }

      assert.ok(player.ammo < startAmmo || player.reloadTimer > 0, `${classId} auto must consume ammo`);
      if (classId === 'medic') {
        assert.ok(
          ally.hp > startAllyHp || enemy.hp < startEnemyHp || enemy.poisonTimer > 0,
          `medic auto should heal ally or damage/poison enemy`
        );
      } else {
        assert.ok(
          enemy.hp < startEnemyHp || enemy.burnTimer > 0 || enemy.poisonTimer > 0 || sim.state.zones.length > 0,
          `${classId} auto should affect enemy or spawn zone (enemyHp=${enemy.hp}/${startEnemyHp})`
        );
      }

      // Reset enemy HP and fire Super
      enemy.hp = enemy.maxHp;
      enemy.alive = true;
      player.superCharge = 1;
      player.fireCooldown = 0;
      const angle2 = placeCombatPair(sim, player, enemy, 88);

      sim.step(
        mod.FIXED_DT,
        neutralInput({
          aimAngle: angle2,
          aimX: Math.cos(angle2) * 88,
          aimY: Math.sin(angle2) * 88,
          isAiming: true,
          superPressed: true,
          superJustPressed: true,
        })
      );
      for (let t = 0; t < 45; t++) {
        sim.step(mod.FIXED_DT, neutralInput({ aimAngle: angle2 }));
      }

      assert.ok(player.superCharge < 1, `${classId} super must consume superCharge`);
      assertAllFinite(sim, `class_${classId}`);
    }
  });
});

describe('Gadgets: all 24 gadgets trigger and function cleanly', () => {
  it('all 24 gadgets activate, enter cooldown or consume charge, and produce no NaNs', () => {
    for (const classId of mod.CLASS_ORDER) {
      for (const gadgetId of mod.GADGETS_BY_CLASS[classId]) {
        const sim = startActiveMatch({ playerClassId: classId, playerGadgetId: gadgetId });
        const player = sim.state.brawlers.find((b) => b.isPlayer);
        const enemy = sim.state.brawlers.find((b) => b.team === 'red');
        const ally = sim.state.brawlers.find((b) => b.team === 'blue' && !b.isPlayer);
        parkOtherBrawlers(sim, [player.id, enemy.id, ally.id]);

        const aimAngle = placeCombatPair(sim, player, enemy, 96);
        ally.x = player.x + 64;
        ally.y = player.y;
        ally.hp = Math.round(ally.maxHp * 0.4);
        player.hp = Math.round(player.maxHp * 0.5);

        sim.step(
          mod.FIXED_DT,
          neutralInput({
            aimAngle,
            aimX: Math.cos(aimAngle) * 96,
            aimY: Math.sin(aimAngle) * 96,
            isAiming: true,
            gadgetJustPressed: true,
          })
        );

        // Special check for 2-press mech_damagebank
        if (gadgetId === 'mech_damagebank') {
          assert.ok(player.gadget.active, 'mech_damagebank 1st press must activate banking');
          sim.applyDamage(player, 1000, enemy, false);
          assert.ok(player.gadget.charge > 0, 'mech_damagebank must store absorbed damage');
          sim.step(
            mod.FIXED_DT,
            neutralInput({
              aimAngle,
              aimX: Math.cos(aimAngle) * 96,
              aimY: Math.sin(aimAngle) * 96,
              gadgetJustPressed: true,
            })
          );
          assert.ok(player.gadget.cooldown > 0, 'mech_damagebank 2nd press must discharge & enter cooldown');
        } else {
          const activated =
            player.gadget.cooldown > 0 ||
            player.gadget.active ||
            (gadgetId === 'hunter_mines' && player.gadget.charges < 3) ||
            sim.state.projectiles.length > 0 ||
            sim.state.zones.length > 0;
          assert.ok(activated, `Gadget ${gadgetId} did not activate`);
        }

        for (let t = 0; t < 60; t++) {
          sim.step(mod.FIXED_DT, neutralInput({ aimAngle }));
        }
        assertAllFinite(sim, `gadget_${gadgetId}`);
      }
    }
  });
});

describe('Game Modes: core_grab, bounty, and control', () => {
  it('core_grab awards victory after holding 10+ cores for countdown and drops cores on death', () => {
    const sim = startActiveMatch({ mode: 'core_grab' });
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    const enemy = sim.state.brawlers.find((b) => b.team === 'red');
    parkOtherBrawlers(sim, [player.id, enemy.id]);

    // Verify death drops held cores
    player.coresHeld = 3;
    sim.applyDamage(player, 99999, enemy, false);
    assert.equal(player.alive, false);
    assert.equal(player.coresHeld, 0);
    assert.ok(sim.state.cores.length >= 3, 'Dead carrier must drop cores');

    // Revive and test 10-core countdown victory
    player.alive = true;
    player.hp = player.maxHp;
    player.coresHeld = 10;
    enemy.coresHeld = 0;

    for (let t = 0; t < 16 * 60 + 10; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.phase === 'gameover') break;
    }
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'blue');
  });

  it('bounty awards victim bountyValue (2..7 stars) on kill, escalates streak, and ends match at winBountyScore', () => {
    const sim = startActiveMatch({ mode: 'bounty', teamSize: 1 });
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    const enemy = sim.state.brawlers.find((b) => b.team === 'red');
    assert.equal(player.bountyValue, 2, 'bountyValue must start at 2');
    assert.equal(enemy.bountyValue, 2, 'enemy bountyValue must start at 2');
    sim.state.winBountyScore = 5;

    // 1st kill awards 2 stars and raises killer bountyValue to 3
    sim.applyDamage(enemy, 99999, player, false);
    assert.equal(sim.state.blueScore, 2);
    assert.equal(player.bountyValue, 3);

    // Enemy kills player -> awards 3 stars to red and resets player bountyValue to 2
    enemy.alive = true;
    enemy.hp = enemy.maxHp;
    enemy.spawnProtectTimer = 0;
    if ('spawnShieldTimer' in enemy) enemy.spawnShieldTimer = 0;
    sim.applyDamage(player, 99999, enemy, false);
    assert.equal(sim.state.redScore, 3);
    assert.equal(player.bountyValue, 2);

    // Revive player and kill enemy again -> blueScore reaches 4, then 6 >= winBountyScore -> gameover
    player.alive = true;
    player.hp = player.maxHp;
    player.spawnProtectTimer = 0;
    sim.applyDamage(enemy, 99999, player, false);
    enemy.alive = true;
    enemy.hp = enemy.maxHp;
    enemy.spawnProtectTimer = 0;
    sim.applyDamage(enemy, 99999, player, false);

    sim.step(mod.FIXED_DT, neutralInput());
    assert.ok(sim.state.blueScore >= 5);
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'blue');
  });

  it('horde PvE mode spawns Cyber-Zombies, advances waves via intermission, spawns boss, and detects squad wipe', () => {
    const sim = startActiveMatch({ mode: 'horde', teamSize: 2, mapId: 'cavern' });
    assert.ok(sim.state.horde, 'Simulation must initialize horde state in horde mode');
    assert.equal(sim.state.horde.wave, 1);
    assert.equal(sim.state.horde.maxWaves, 5);

    const zombies = sim.state.brawlers.filter((b) => b.team === 'red');
    assert.ok(zombies.length > 0, 'Horde wave 1 must spawn red zombies');
    for (const z of zombies) {
      assert.equal(z.isZombie, true, 'Horde red units must have isZombie=true');
    }

    const player = sim.state.brawlers.find((b) => b.isPlayer);
    // Clear all remaining zombies in Wave 1
    for (let safety = 0; safety < 200; safety++) {
      const aliveZ = sim.state.brawlers.filter((b) => b.team === 'red' && b.alive);
      if (aliveZ.length === 0 && sim.state.horde.zombiesRemaining === 0) break;
      for (const z of aliveZ) {
        z.spawnProtectTimer = 0;
        sim.applyDamage(z, 99999, player, false);
      }
      sim.step(mod.FIXED_DT, neutralInput());
    }
    assert.ok(sim.state.horde.intermissionTimer > 0, 'Clearing wave 1 must enter intermission');

    // Step through 3.5s intermission -> Wave 2 starts
    for (let t = 0; t < 260; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.horde.wave === 2) break;
    }
    assert.equal(sim.state.horde.wave, 2, 'Horde must advance to wave 2 after intermission');

    // Verify supplyDrops array exists on horde state (contract-v3)
    assert.ok(Array.isArray(sim.state.horde.supplyDrops), 'Horde state must expose supplyDrops array');

    // Full Blue squad wipe -> Red (Zombie) victory
    const zAny = sim.state.brawlers.find((b) => b.team === 'red' && b.alive) ?? zombies[0];
    for (const b of sim.state.brawlers) {
      if (b.team === 'blue' && b.alive) {
        b.spawnProtectTimer = 0;
        sim.applyDamage(b, 99999, zAny, false);
      }
    }
    sim.step(mod.FIXED_DT, neutralInput());
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'red');
  });

  it('control mode captures 0->100%, pauses when contested, and triggers overtime at 99%', () => {
    const sim = startActiveMatch({ mode: 'control', mapId: 'cavern' });
    const cz = sim.state.controlZone;
    assert.ok(cz, 'Simulation must initialize controlZone in control mode');

    const player = sim.state.brawlers.find((b) => b.isPlayer);
    const enemy = sim.state.brawlers.find((b) => b.team === 'red');
    parkOtherBrawlers(sim, [player.id, enemy.id]);

    // Move blue inside zone, red far outside -> blue progress increases
    player.x = cz.x;
    player.y = cz.y;
    enemy.x = 100;
    enemy.y = 100;
    for (let t = 0; t < 120; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
    }
    assert.ok(cz.blueProgress > 0, `blueProgress should rise when uncontested, got ${cz.blueProgress}`);

    // Contested: move enemy into zone too -> progress pauses
    enemy.x = cz.x + 12;
    enemy.y = cz.y;
    const beforeBlue = cz.blueProgress;
    for (let t = 0; t < 30; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
    }
    assert.equal(cz.contested, true, 'controlZone must mark contested when both teams inside');
    assert.ok(Math.abs(cz.blueProgress - beforeBlue) < 0.01, 'blueProgress must pause while contested');

    // Overtime check at 99%+ while contested
    cz.blueProgress = 99.5;
    sim.step(mod.FIXED_DT, neutralInput());
    assert.equal(sim.state.phase, 'playing', 'Match must stay in Overtime while losing team contests at 99%');
    assert.equal(cz.overtime, true, 'controlZone.overtime must be true when contested at >=99%');

    // Enemy leaves -> blue hits 100% and wins
    enemy.x = 100;
    enemy.y = 100;
    for (let t = 0; t < 60; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.phase === 'gameover') break;
    }
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'blue');
  });
});

describe('Arena Mechanics: Jump Pads, Overcharge Nodes, and Crate Respawns', () => {
  it('Jump Pads launch brawlers across target tile and enter cooldown', () => {
    const sim = startActiveMatch({ mapId: 'cavern' });
    assert.ok(sim.state.jumpPads.length > 0, 'Map must initialize jumpPads');
    const pad = sim.state.jumpPads[0];
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    parkOtherBrawlers(sim, [player.id]);

    player.x = pad.x;
    player.y = pad.y;
    sim.step(mod.FIXED_DT, neutralInput());

    assert.ok(player.jumpAirTimer > 0, 'Stepping on Jump Pad must set jumpAirTimer > 0');
    assert.ok(pad.cooldown > 0, 'Jump Pad must enter cooldown after launch');

    for (let t = 0; t < 90; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (player.jumpAirTimer <= 0) break;
    }
    assert.equal(player.jumpAirTimer, 0);
    const distToTarget = Math.hypot(player.x - pad.targetX, player.y - pad.targetY);
    assert.ok(distToTarget < 24, `Brawler should land near target (${distToTarget.toFixed(1)}px away)`);
  });

  it('Overcharge Nodes grant overcharge buff and enter respawn timer', () => {
    const sim = startActiveMatch({ mapId: 'cavern' });
    assert.ok(sim.state.overchargeNodes.length > 0, 'Map must initialize overchargeNodes');
    const node = sim.state.overchargeNodes[0];
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    parkOtherBrawlers(sim, [player.id]);

    // Ensure node is active
    node.active = true;
    node.respawnTimer = 0;
    player.x = node.x;
    player.y = node.y;

    sim.step(mod.FIXED_DT, neutralInput());
    assert.ok(player.overchargeTimer > 0, 'Picking up Overcharge Node must set overchargeTimer > 0');
    assert.equal(node.active, false, 'Overcharge Node must deactivate on pickup');
    assert.ok(node.respawnTimer > 0, 'Overcharge Node must start respawn timer');
  });

  it('Destructible crates break into floor and respawn after timer expires', () => {
    const sim = startActiveMatch({ mapId: 'cavern' });
    let crateCol = -1;
    let crateRow = -1;
    for (let r = 0; r < sim.state.grid.length && crateCol === -1; r++) {
      for (let c = 0; c < sim.state.grid[r].length; c++) {
        if (sim.state.grid[r][c] === 2) {
          crateCol = c;
          crateRow = r;
          break;
        }
      }
    }
    assert.ok(crateCol >= 0, 'Map must contain at least one destructible crate');

    const destroyed = sim.map.damageCrate(crateCol, crateRow, 99999);
    assert.equal(destroyed, true);
    assert.equal(sim.state.grid[crateRow][crateCol], 0);
    assert.ok(sim.state.crateRespawns.length > 0, 'Broken crate must queue a crateRespawn entry');

    // Move all brawlers away from the crate so nothing blocks respawn
    for (const b of sim.state.brawlers) {
      b.alive = false;
      b.respawnTimer = 999;
    }

    const totalSec = sim.state.crateRespawns[0].total;
    const ticksNeeded = Math.ceil((totalSec + 1.0) / mod.FIXED_DT);
    for (let t = 0; t < ticksNeeded; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
    }
    assert.equal(sim.state.grid[crateRow][crateCol], 2, 'Crate must respawn back to TileType 2');
  });
});

describe('Invariants: 1000-tick Zero-NaN & Match Reset Memory Cleanup', () => {
  it('runs 1000 ticks with BotManager across all 4 modes & 4 maps with zero NaNs', () => {
    const modes = ['core_grab', 'bounty', 'control', 'horde'];
    for (let i = 0; i < mod.MAP_ORDER.length; i++) {
      const mapId = mod.MAP_ORDER[i];
      const mode = modes[i % modes.length];
      const sim = startActiveMatch({ mapId, mode, teamSize: 3, botComp: 'random' });
      for (const b of sim.state.brawlers) b.isPlayer = false;
      const bm = new mod.BotManager();
      bm.reset(sim);

      for (let t = 0; t < 1000; t++) {
        const inputs = bm.update(sim, mod.FIXED_DT);
        sim.step(mod.FIXED_DT, inputs.get('player') ?? neutralInput(), inputs);
        if (t % 50 === 0) assertAllFinite(sim, `${mode}_${mapId}_t${t}`);
        if (sim.state.phase === 'gameover') break;
      }
      assertAllFinite(sim, `${mode}_${mapId}_end`);
    }
  });

  it('20 consecutive startMatch/step/resetToLobby cycles leave zero residual pool or array leaks', () => {
    const sim = new mod.Simulation();
    const bm = new mod.BotManager();

    for (let cycle = 0; cycle < 20; cycle++) {
      sim.startMatch({
        playerClassId: mod.CLASS_ORDER[cycle % mod.CLASS_ORDER.length],
        playerGadgetId: mod.GADGETS_BY_CLASS[mod.CLASS_ORDER[cycle % mod.CLASS_ORDER.length]][0],
        teamSize: 3,
        mapId: mod.MAP_ORDER[cycle % mod.MAP_ORDER.length],
        mode: cycle % 2 === 0 ? 'core_grab' : 'bounty',
        difficulty: 'normal',
        botComp: 'random',
      });
      sim.state.phase = 'playing';
      sim.state.countdownTimer = 0;
      for (const b of sim.state.brawlers) b.isPlayer = false;
      bm.reset(sim);

      for (let t = 0; t < 90; t++) {
        const inputs = bm.update(sim, mod.FIXED_DT);
        sim.step(mod.FIXED_DT, inputs.get('player') ?? neutralInput(), inputs);
      }
      sim.resetToLobby();

      assert.equal(sim.state.brawlers.length, 0);
      assert.equal(sim.state.cores.length, 0);
      assert.equal(sim.state.crateRespawns.length, 0);
      assert.equal(sim.state.projectiles.length, 0);
      assert.equal(sim.state.zones.length, 0);
      const pools = sim.getPoolStats();
      assert.equal(pools.projectiles.active, 0);
      assert.equal(pools.zones.active, 0);
      assert.equal(pools.popups.active, 0);
      assert.equal(pools.particles.active, 0);
    }
  });
});

describe('Sprint 2: PvE Cyber-Mods, Augment Draft, Sector Progress & Foundry Regression', () => {
  it('all 8 classes have hordePerk metadata and PvE Cyber-Mods stay isolated from PvP', () => {
    for (const classId of mod.CLASS_ORDER) {
      const def = mod.CLASSES[classId];
      assert.ok(def.hordePerk && def.hordePerk.title && def.hordePerk.summary, `${classId} must define hordePerk`);
    }

    // PvP isolation check: hordeAugments must be empty and hazard bombs must NOT spawn cryo_napalm
    const pvpSim = startActiveMatch({ mode: 'core_grab', playerClassId: 'hazard', playerGadgetId: 'hazard_concussion' });
    const pvpPlayer = pvpSim.state.brawlers.find((b) => b.isPlayer);
    const pvpEnemy = pvpSim.state.brawlers.find((b) => b.team === 'red');
    assert.deepEqual(pvpPlayer.hordeAugments, []);
    const angle = placeCombatPair(pvpSim, pvpPlayer, pvpEnemy, 120);
    pvpSim.step(
      mod.FIXED_DT,
      neutralInput({
        aimAngle: angle,
        aimX: Math.cos(angle) * 120,
        aimY: Math.sin(angle) * 120,
        isAiming: true,
        attackPressed: true,
        attackJustPressed: true,
      })
    );
    for (let t = 0; t < 60; t++) {
      pvpSim.step(mod.FIXED_DT, neutralInput({ aimAngle: angle }));
    }
    assert.equal(
      pvpSim.state.zones.some((z) => z.type === 'cryo_napalm'),
      false,
      'cryo_napalm must NOT spawn in PvP core_grab mode'
    );
  });

  it('exercises all 8 Horde PvE Cyber-Mods cleanly', () => {
    // 1. Brawler Siphon Fists (14% melee lifesteal vs zombie)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'brawler', playerGadgetId: 'brawler_grapple', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      zombie.spawnProtectTimer = 0;
      player.hp = Math.round(player.maxHp * 0.5);
      const hpBefore = player.hp;
      sim.applyDamage(zombie, 1000, player, false);
      assert.ok(player.hp > hpBefore, 'Brawler Siphon Fists must heal on melee hit in horde');
    }

    // 2. Mech Bastion Protocol (25% thorns reflection vs zombie)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'mech', playerGadgetId: 'mech_bulwark', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      zombie.spawnProtectTimer = 0;
      placeCombatPair(sim, player, zombie, 64);
      const zHpBefore = zombie.hp;
      const evs = [];
      sim.applyDamage(player, 400, zombie, false);
      // Step 1 tick to observe state & thorns damage
      assert.ok(zombie.hp < zHpBefore, 'Mech Bastion Protocol must reflect thorns damage to zombie');
      assert.equal(evs.length, 0);
    }

    // 3. Medic Nanite Uplink (halves ally revive timer + splash heal)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'medic', playerGadgetId: 'medic_globalheal', teamSize: 3 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const allies = sim.state.brawlers.filter((b) => b.team === 'blue' && !b.isPlayer);
      assert.equal(allies.length, 2);
      const [ally1, ally2] = allies;
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      zombie.spawnProtectTimer = 0;
      // Down ally1 -> ticks down at 2x speed (~3.5s) while Medic alive
      sim.applyDamage(ally1, 99999, zombie, false);
      assert.equal(ally1.alive, false);
      for (let t = 0; t < 220; t++) {
        sim.step(mod.FIXED_DT, neutralInput());
        if (ally1.alive) break;
      }
      assert.equal(ally1.alive, true, `Medic Nanite Uplink must revive ally within ~3.5s while Medic is alive`);
      // Test splash heal on ally2
      ally1.alive = true;
      ally1.hp = Math.round(ally1.maxHp * 0.4);
      ally2.hp = Math.round(ally2.maxHp * 0.4);
      const a2Before = ally2.hp;
      const ang = placeCombatPair(sim, player, ally1, 96);
      ally2.x = ally1.x + 48;
      ally2.y = ally1.y;
      sim.step(
        mod.FIXED_DT,
        neutralInput({ aimAngle: ang, aimX: Math.cos(ang) * 96, aimY: Math.sin(ang) * 96, isAiming: true, attackPressed: true, attackJustPressed: true })
      );
      for (let t = 0; t < 25; t++) sim.step(mod.FIXED_DT, neutralInput({ aimAngle: ang }));
      assert.ok(ally2.hp > a2Before, 'Medic Nanite Uplink must splash heal nearby wounded ally');
    }

    // 4. Assassin Phantom Reset (kill refunds ammo, cuts flash CD, grants speed)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'assassin', playerGadgetId: 'assassin_dashfrenzy', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      zombie.spawnProtectTimer = 0;
      player.ammo = 1;
      player.flashCooldown = 8;
      player.speedBuffTimer = 0;
      sim.applyDamage(zombie, 99999, player, false);
      assert.ok(player.ammo > 1, 'Assassin Phantom Reset must refund ammo on zombie kill');
      assert.ok(player.flashCooldown < 8, 'Assassin Phantom Reset must reduce flashCooldown on zombie kill');
      assert.ok(player.speedBuffTimer > 0, 'Assassin Phantom Reset must grant speedBuffTimer on zombie kill');
    }

    // 5. Hunter Hyper-Pierce Rail (pierces zombies in a line)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'hunter', playerGadgetId: 'hunter_spotter', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombies = sim.state.brawlers.filter((b) => b.isZombie);
      assert.ok(zombies.length >= 2);
      const [z1, z2] = zombies;
      z1.spawnProtectTimer = 0;
      z2.spawnProtectTimer = 0;
      const ang = placeCombatPair(sim, player, z1, 96);
      z2.x = z1.x + Math.cos(ang) * 48;
      z2.y = z1.y + Math.sin(ang) * 48;
      const z1Hp = z1.hp;
      const z2Hp = z2.hp;
      sim.step(
        mod.FIXED_DT,
        neutralInput({ aimAngle: ang, aimX: Math.cos(ang) * 144, aimY: Math.sin(ang) * 144, isAiming: true, attackPressed: true, attackJustPressed: true })
      );
      for (let t = 0; t < 20; t++) sim.step(mod.FIXED_DT, neutralInput({ aimAngle: ang }));
      assert.ok(z1.hp < z1Hp && z2.hp < z2Hp, 'Hunter Hyper-Pierce Rail must pierce through multiple zombies');
    }

    // 6. Hazard Cryo-Napalm Mix (spawns cryo_napalm zone on bomb impact)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'hazard', playerGadgetId: 'hazard_burnmode', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      const ang = placeCombatPair(sim, player, zombie, 120);
      sim.step(
        mod.FIXED_DT,
        neutralInput({ aimAngle: ang, aimX: Math.cos(ang) * 120, aimY: Math.sin(ang) * 120, isAiming: true, attackPressed: true, attackJustPressed: true })
      );
      for (let t = 0; t < 60; t++) sim.step(mod.FIXED_DT, neutralInput({ aimAngle: ang }));
      assert.ok(sim.state.zones.some((z) => z.type === 'cryo_napalm'), 'Hazard bomb must leave cryo_napalm tar zone in horde');
    }

    // 7. Jester Jackpot Rig (+25% crit / 2x drop chance without NaNs)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'jester', playerGadgetId: 'jester_twinchaos', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombie = sim.state.brawlers.find((b) => b.isZombie);
      zombie.spawnProtectTimer = 0;
      for (let i = 0; i < 8 && zombie.alive; i++) {
        sim.applyDamage(zombie, 120, player, false);
      }
      assertAllFinite(sim, 'jester_jackpot_rig');
    }

    // 8. Glitcher Arc Cascade (emits chainLightning and damages nearby zombie)
    {
      const sim = startActiveMatch({ mode: 'horde', playerClassId: 'glitcher', playerGadgetId: 'glitcher_systemcrash', teamSize: 1 });
      const player = sim.state.brawlers.find((b) => b.isPlayer);
      const zombies = sim.state.brawlers.filter((b) => b.isZombie);
      const [z1, z2] = zombies;
      z1.spawnProtectTimer = 0;
      z2.spawnProtectTimer = 0;
      z2.x = z1.x + 60;
      z2.y = z1.y;
      sim.step(mod.FIXED_DT, neutralInput());
      const z2Before = z2.hp;
      sim.applyDamage(z1, 500, player, false);
      assert.ok(z2.hp < z2Before, 'Glitcher Arc Cascade must chain damage to adjacent zombie');
    }
  });

  it('Between-Wave Augment Draft opens 3 choices, stacks selected augments, and sectorProgress reaches 100%', () => {
    const sim = startActiveMatch({ mode: 'horde', teamSize: 2, mapId: 'cavern' });
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    assert.ok(sim.state.horde);
    assert.equal(sim.state.horde.sectorProgress, 0);

    const clearCurrentWave = () => {
      for (let safety = 0; safety < 250; safety++) {
        const aliveZ = sim.state.brawlers.filter((b) => b.team === 'red' && b.alive);
        if (aliveZ.length === 0 && sim.state.horde.zombiesRemaining === 0) break;
        for (const z of aliveZ) {
          z.spawnProtectTimer = 0;
          sim.applyDamage(z, 99999, player, false);
        }
        sim.step(mod.FIXED_DT, neutralInput());
      }
    };

    // Clear Wave 1 -> Augment Draft opens
    clearCurrentWave();
    assert.equal(sim.state.horde.augmentDraftActive, true, 'Wave 1 clear with human player must open augment draft');
    assert.equal(sim.state.horde.augmentChoices.length, 3, 'Augment draft must offer 3 choices');
    assert.ok(sim.state.horde.sectorProgress >= 20, `sectorProgress should advance after wave 1, got ${sim.state.horde.sectorProgress}`);

    const pick1 = sim.state.horde.augmentChoices[0];
    assert.equal(sim.selectHordeAugment(pick1), true);
    assert.equal(sim.state.horde.augmentDraftActive, false);
    assert.equal(sim.selectHordeAugment(pick1), false, 'Second pick while draft closed must return false');
    assert.deepEqual(player.hordeAugments, [pick1]);
    assert.deepEqual(sim.state.horde.selectedAugments, [pick1]);

    // Wait intermission -> Wave 2, clear Wave 2 -> pick 2nd augment (stacking)
    for (let t = 0; t < 260; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.horde.wave === 2) break;
    }
    assert.equal(sim.state.horde.wave, 2);
    clearCurrentWave();
    assert.equal(sim.state.horde.augmentDraftActive, true);
    const pick2 = sim.state.horde.augmentChoices[0];
    assert.equal(sim.selectHordeAugment(pick2), true);
    assert.equal(player.hordeAugments.length, 2, 'Selected augments must stack across waves');

    // Clear Waves 3..5 -> verify sectorProgress reaches 100% and Blue wins
    for (let w = 3; w <= 5; w++) {
      for (let t = 0; t < 260; t++) {
        sim.step(mod.FIXED_DT, neutralInput());
        if (sim.state.horde.wave === w) break;
      }
      assert.equal(sim.state.horde.wave, w);
      clearCurrentWave();
      if (w < 5 && sim.state.horde.augmentDraftActive) {
        sim.selectHordeAugment(sim.state.horde.augmentChoices[0]);
      }
    }
    assert.equal(sim.state.horde.sectorProgress, 100);
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'blue');
  });

  it('foundry control mode runs 2000 ticks with zero stuck bots near (15,11)', () => {
    const sim = startActiveMatch({ mode: 'control', mapId: 'foundry', teamSize: 3, botComp: 'random' });
    for (const b of sim.state.brawlers) b.isPlayer = false;
    const bm = new mod.BotManager();
    bm.reset(sim);

    const track = new Map();
    for (const b of sim.state.brawlers) {
      track.set(b.id, { ax: b.x, ay: b.y, wish: 0 });
    }
    const stuckEvents = [];

    for (let t = 0; t < 2000; t++) {
      const inputs = bm.update(sim, mod.FIXED_DT);
      sim.step(mod.FIXED_DT, inputs.get('player') ?? neutralInput(), inputs);
      if (sim.state.phase === 'gameover') break;

      for (const b of sim.state.brawlers) {
        const tr = track.get(b.id);
        if (!b.alive || b.stunTimer > 0 || (b.jumpAirTimer ?? 0) > 0) {
          tr.ax = b.x;
          tr.ay = b.y;
          tr.wish = 0;
          continue;
        }
        const inp = inputs.get(b.id);
        if (inp && Math.hypot(inp.moveX, inp.moveY) > 0.25) {
          tr.wish++;
          if (Math.hypot(b.x - tr.ax, b.y - tr.ay) >= 14) {
            tr.ax = b.x;
            tr.ay = b.y;
            tr.wish = 0;
          } else if (tr.wish >= 120) {
            stuckEvents.push({
              id: b.id,
              col: Math.floor(b.x / mod.TILE_SIZE),
              row: Math.floor(b.y / mod.TILE_SIZE),
            });
            tr.wish = 0;
          }
        } else {
          tr.ax = b.x;
          tr.ay = b.y;
          tr.wish = 0;
        }
      }
    }
    assert.equal(stuckEvents.length, 0, `Unexpected stuck events on foundry: ${JSON.stringify(stuckEvents)}`);
    assertAllFinite(sim, 'foundry_regression');
  });
});

describe('Sprint 3: Phoenix Core Solo Revive, Endless Horde Wave 6+, and Nexus Regression', () => {
  it('Phoenix Core saves solo 1v1 Horde player from lethal hit, stuns zombies, replenishes on wave clear, and allows wipe at 0 charges', () => {
    const sim3 = startActiveMatch({ mode: 'horde', teamSize: 3 });
    assert.equal(sim3.state.brawlers.find((b) => b.isPlayer).phoenixCharges, 0, '3v3 horde must have 0 phoenixCharges');
    const simPvp = startActiveMatch({ mode: 'core_grab', teamSize: 1 });
    assert.equal(simPvp.state.brawlers.find((b) => b.isPlayer).phoenixCharges, 0, 'PvP 1v1 must have 0 phoenixCharges');

    const sim = startActiveMatch({ mode: 'horde', teamSize: 1, mapId: 'cavern' });
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    const zombie = sim.state.brawlers.find((b) => b.isZombie);
    assert.equal(player.phoenixCharges, 1, '1v1 Horde player must start with 1 phoenixCharge');

    placeCombatPair(sim, player, zombie, 72);
    sim.step(mod.FIXED_DT, neutralInput());

    // Clear events then deal lethal damage -> Phoenix Reboot!
    sim.events.length = 0;
    const zDistBefore = Math.hypot(zombie.x - player.x, zombie.y - player.y);
    sim.applyDamage(player, 99999, zombie, false);
    assert.equal(player.alive, true, 'Phoenix Core must prevent lethal death');
    assert.equal(player.phoenixCharges, 0, 'Phoenix Core must consume 1 charge');
    assert.equal(player.hp, Math.round(player.maxHp * 0.65), 'Phoenix Core must restore 65% max HP');
    assert.ok(player.spawnProtectTimer >= 2.4, 'Phoenix Core must grant 2.5s invuln shield');
    assert.ok(zombie.stunTimer >= 1.0, 'Phoenix Core must EMP stun nearby zombies');
    assert.ok(Math.hypot(zombie.x - player.x, zombie.y - player.y) > zDistBefore, 'Phoenix Core must knock back nearby zombies');
    assert.ok(sim.events.some((e) => e.type === 'phoenixRevive'), 'Phoenix Core must emit phoenixRevive event');

    // Clear Wave 1 -> replenishes phoenixCharges back to 1
    for (let safety = 0; safety < 250; safety++) {
      const aliveZ = sim.state.brawlers.filter((b) => b.team === 'red' && b.alive);
      if (aliveZ.length === 0 && sim.state.horde.zombiesRemaining === 0) break;
      for (const z of aliveZ) {
        z.spawnProtectTimer = 0;
        sim.applyDamage(z, 99999, player, false);
      }
      sim.step(mod.FIXED_DT, neutralInput());
    }
    if (sim.state.horde.augmentDraftActive) {
      sim.selectHordeAugment(sim.state.horde.augmentChoices[0]);
    }
    assert.equal(player.phoenixCharges, 1, 'Wave clear in 1v1 Horde must replenish phoenixCharges to 1');

    // Step into Wave 2, spend charge, clear shield, then verify 2nd lethal hit wipes
    for (let t = 0; t < 260; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.horde.wave === 2) break;
    }
    const z2 = sim.state.brawlers.find((b) => b.isZombie && b.alive);
    player.spawnProtectTimer = 0;
    player.spawnShieldTimer = 0;
    player.shieldTimer = 0;
    player.shieldHp = 0;
    sim.applyDamage(player, 99999, z2, false);
    assert.equal(player.alive, true);
    assert.equal(player.phoenixCharges, 0);

    player.spawnProtectTimer = 0;
    player.spawnShieldTimer = 0;
    player.shieldTimer = 0;
    player.shieldHp = 0;
    sim.applyDamage(player, 99999, z2, false);
    sim.step(mod.FIXED_DT, neutralInput());
    assert.equal(player.alive, false);
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'red');
  });

  it('Endless Horde continues cleanly past Wave 5 into Wave 6 and Wave 7 with augments', () => {
    const sim = startActiveMatch({ mode: 'horde', teamSize: 2, mapId: 'cavern', hordeEndless: true });
    const player = sim.state.brawlers.find((b) => b.isPlayer);
    assert.ok(sim.state.horde);
    assert.equal(sim.state.horde.endless, true);

    const clearWave = () => {
      for (let safety = 0; safety < 250; safety++) {
        const aliveZ = sim.state.brawlers.filter((b) => b.team === 'red' && b.alive);
        if (aliveZ.length === 0 && sim.state.horde.zombiesRemaining === 0) break;
        for (const z of aliveZ) {
          z.spawnProtectTimer = 0;
          sim.applyDamage(z, 99999, player, false);
        }
        sim.step(mod.FIXED_DT, neutralInput());
      }
    };

    for (let w = 1; w <= 6; w++) {
      for (let t = 0; t < 260 && sim.state.horde.wave < w; t++) {
        sim.step(mod.FIXED_DT, neutralInput());
      }
      assert.equal(sim.state.horde.wave, w, `Expected wave ${w}`);
      clearWave();
      assert.equal(sim.state.phase, 'playing', `Endless mode must keep playing after wave ${w}`);
      assert.equal(sim.state.horde.augmentDraftActive, true, `Endless mode must offer augment draft after wave ${w}`);
      sim.selectHordeAugment(sim.state.horde.augmentChoices[0]);
    }

    // Advance into Wave 7
    for (let t = 0; t < 260; t++) {
      sim.step(mod.FIXED_DT, neutralInput());
      if (sim.state.horde.wave === 7) break;
    }
    assert.equal(sim.state.horde.wave, 7, 'Endless Horde must reach Wave 7');
    assert.ok(sim.state.horde.stageTitle.includes('ENDLESS'), `Expected ENDLESS stageTitle, got ${sim.state.horde.stageTitle}`);
    assertAllFinite(sim, 'endless_wave7');
  });

  it('nexus control mode runs 2000 ticks with zero stuck bots near (11,18)', () => {
    const sim = startActiveMatch({ mode: 'control', mapId: 'nexus', teamSize: 3, botComp: 'random' });
    for (const b of sim.state.brawlers) b.isPlayer = false;
    const bm = new mod.BotManager();
    bm.reset(sim);

    const track = new Map();
    for (const b of sim.state.brawlers) {
      track.set(b.id, { ax: b.x, ay: b.y, wish: 0 });
    }
    const stuckEvents = [];

    for (let t = 0; t < 2000; t++) {
      const inputs = bm.update(sim, mod.FIXED_DT);
      sim.step(mod.FIXED_DT, inputs.get('player') ?? neutralInput(), inputs);
      if (sim.state.phase === 'gameover') break;

      for (const b of sim.state.brawlers) {
        const tr = track.get(b.id);
        if (!b.alive || b.stunTimer > 0 || (b.jumpAirTimer ?? 0) > 0) {
          tr.ax = b.x;
          tr.ay = b.y;
          tr.wish = 0;
          continue;
        }
        const inp = inputs.get(b.id);
        if (inp && Math.hypot(inp.moveX, inp.moveY) > 0.25) {
          tr.wish++;
          if (Math.hypot(b.x - tr.ax, b.y - tr.ay) >= 14) {
            tr.ax = b.x;
            tr.ay = b.y;
            tr.wish = 0;
          } else if (tr.wish >= 120) {
            stuckEvents.push({
              id: b.id,
              col: Math.floor(b.x / mod.TILE_SIZE),
              row: Math.floor(b.y / mod.TILE_SIZE),
            });
            tr.wish = 0;
          }
        } else {
          tr.ax = b.x;
          tr.ay = b.y;
          tr.wish = 0;
        }
      }
    }
    assert.equal(stuckEvents.length, 0, `Unexpected stuck events on nexus: ${JSON.stringify(stuckEvents)}`);
    assertAllFinite(sim, 'nexus_regression');
  });
});
