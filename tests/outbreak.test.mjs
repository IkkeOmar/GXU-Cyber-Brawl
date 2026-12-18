// Dead Circuit ('outbreak') rule tests. Every rule in docs/UPGRADE_PLAN.md has a test here.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadSim, neutralInput, startMatch, skipCountdown, step } from './helpers.mjs';

let mod;
before(async () => {
  mod = await loadSim();
});

const player = (sim) => sim.state.brawlers.find((b) => b.isPlayer);
const zombies = (sim) => sim.state.brawlers.filter((b) => b.isZombie && b.alive);

/** Adds one zombie to a quiet match (the round is in intermission, so nothing else spawns). */
function addZombie(sim, archetype = 'runner') {
  const z = sim.spawnOutbreakZombie(archetype, sim.state.outbreak.breaches[0]);
  z.spawnShieldTimer = 0;
  z.spawnProtectTimer = 0;
  return z;
}

/** An outbreak match with no zombies and no round progress, for testing stations, revives and rules. */
function quietOutbreak(overrides = {}) {
  const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 42, ...overrides }));
  const o = sim.state.outbreak;
  sim.outbreakBreachQueues.forEach((q) => (q.length = 0));
  for (const b of sim.state.brawlers) if (b.isZombie) b.alive = false;
  sim.outbreakRoundActive = false;
  o.intermissionTimer = 9999;
  step(mod, sim, 2);
  return sim;
}

describe('Dead Circuit: setup', () => {
  it('creates breaches, stations and starting Salvage', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 1 }));
    const o = sim.state.outbreak;
    assert.ok(o, 'outbreak state exists');
    assert.equal(o.salvage, 500);
    assert.equal(o.round, 1);
    assert.ok(o.breaches.length >= 4 && o.breaches.length <= 6, 'breaches ' + o.breaches.length);
    assert.equal(o.stations.length, 6, 'one station per kind');
    for (const br of o.breaches) {
      assert.equal(br.planks, 6);
      assert.equal(br.maxPlanks, 6);
      assert.ok(sim.map.isWalkableAt(br.col, br.row), 'breach on a walkable tile');
    }
    for (const s of o.stations) {
      assert.ok(sim.map.isWalkableAt(s.col, s.row), 'station on a walkable tile');
      assert.ok(s.cost > 0);
    }
  });

  it('places breaches away from Blue spawns', () => {
    for (const mapId of mod.MAP_ORDER) {
      const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', mapId, seed: 7 }));
      const blue = sim.state.brawlers.filter((b) => b.team === 'blue');
      for (const br of sim.state.outbreak.breaches) {
        for (const b of blue) {
          const d = Math.hypot(b.x - br.x, b.y - br.y) / mod.TILE_SIZE;
          assert.ok(d >= 8, mapId + ': breach ' + d.toFixed(1) + ' tiles from a Blue spawn');
        }
      }
    }
  });

  it('round one budget follows the formula', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 3 }));
    // clamp(round((6 + 2.2 + 0.12) * 1.0), 6, 60) = 8 for a trio
    assert.equal(sim.state.outbreak.totalRoundZombies, 8);
  });
});

describe('Dead Circuit: breaches', () => {
  it('zombies tear planks down before entering, then spawn', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 11 }));
    const o = sim.state.outbreak;
    const startPlanks = o.breaches.reduce((a, b) => a + b.planks, 0);
    let sawOpen = false;
    for (let i = 0; i < 60 * 30 && zombies(sim).length === 0; i++) {
      sim.step(mod.FIXED_DT, neutralInput());
      for (const ev of sim.step === undefined ? [] : []) void ev;
    }
    const endPlanks = o.breaches.reduce((a, b) => a + b.planks, 0);
    assert.ok(endPlanks < startPlanks, 'planks were torn down');
    assert.ok(zombies(sim).length > 0, 'zombies entered after tearing');
    void sawOpen;
  });

  it('holds zombies behind intact planks', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 12 }));
    // First 0.5 s: every breach still has all six planks and no zombie is inside.
    step(mod, sim, 30);
    assert.equal(zombies(sim).length, 0);
    for (const br of sim.state.outbreak.breaches) assert.equal(br.planks, 6);
  });

  it('repairing costs Salvage and adds a plank', () => {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    const br = o.breaches[0];
    br.planks = 3;
    const p = player(sim);
    p.x = br.x;
    p.y = br.y;
    o.salvage = 500;
    step(mod, sim, 45, neutralInput({ interactPressed: true }));
    assert.equal(br.planks, 4);
    assert.equal(o.salvage, 480);
  });

  it('repairing without Salvage fails', () => {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    const br = o.breaches[0];
    br.planks = 3;
    const p = player(sim);
    p.x = br.x;
    p.y = br.y;
    o.salvage = 5;
    step(mod, sim, 45, neutralInput({ interactPressed: true }));
    assert.equal(br.planks, 3);
    assert.equal(o.salvage, 5);
  });
});

describe('Dead Circuit: stations', () => {
  function atStation(kind, salvage = 5000) {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    const s = o.stations.find((x) => x.kind === kind);
    const p = player(sim);
    p.x = s.x;
    p.y = s.y;
    p.hp = Math.round(p.maxHp * 0.3);
    o.salvage = salvage;
    return { sim, o, s, p };
  }

  it('shows a prompt when the player stands at a station', () => {
    const { sim, o } = atStation('stim');
    step(mod, sim, 2);
    assert.ok(o.prompt, 'prompt exists');
    assert.equal(o.prompt.kind, 'station');
    assert.equal(o.prompt.cost, 300);
    assert.equal(o.prompt.affordable, true);
  });

  it('Stim heals 50% and costs 300', () => {
    const { sim, o, p } = atStation('stim');
    const hp0 = p.hp;
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(o.salvage, 4700);
    assert.ok(p.hp >= hp0 + Math.round(p.maxHp * 0.5) - 1, 'healed ' + (p.hp - hp0));
  });

  it('Charge Station fills super, gadget and ammo', () => {
    const { sim, p } = atStation('charge');
    p.superCharge = 0.1;
    p.ammo = 0;
    p.gadget.cooldown = 9;
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(p.superCharge, 1);
    assert.equal(p.gadget.cooldown, 0);
    assert.equal(p.ammo, p.maxAmmo);
  });

  it('Plating raises max HP by 35% and heals to full', () => {
    const { sim, p } = atStation('rig_plating');
    const max0 = p.maxHp;
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(p.maxHp, Math.round(max0 * 1.35));
    assert.equal(p.hp, p.maxHp);
    assert.deepEqual(p.rigMods, ['plating']);
  });

  it('rig mods are capped at two per brawler', () => {
    const { sim, p, o } = atStation('rig_coil');
    p.rigMods = ['plating', 'secondwind'];
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(p.rigMods.length, 2);
    assert.equal(o.salvage, 5000, 'no Salvage spent when the slots are full');
  });

  it('a rig mod cannot be bought twice', () => {
    const { sim, p, o } = atStation('rig_coil');
    p.rigMods = ['coil'];
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(o.salvage, 5000);
  });

  it('Blind Cache grants an augment and its price climbs by 250 up to 1750', () => {
    const { sim, o, s, p } = atStation('blind_cache');
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(p.hordeAugments.length, 1);
    assert.equal(o.salvage, 5000 - 950);
    assert.equal(s.cost, 1200);
    s.cooldown = 0;
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(s.cost, 1450);
  });

  it('cannot buy without enough Salvage', () => {
    const { sim, o } = atStation('rig_plating', 100);
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.equal(o.salvage, 100);
  });

  it('a station goes on cooldown for 30 s after a purchase', () => {
    const { sim, s } = atStation('stim');
    step(mod, sim, 40, neutralInput({ interactPressed: true }));
    assert.ok(s.cooldown > 29 && s.cooldown <= 30);
  });
});

describe('Dead Circuit: downed, revive, Second Wind', () => {
  function squad(sim) {
    return sim.state.brawlers.filter((b) => b.team === 'blue' && !b.isZombie);
  }

  it('a lethal hit downs a squad member instead of killing them', () => {
    const sim = quietOutbreak();
    const p = player(sim);
    const z = sim.state.brawlers.find((b) => b.isZombie);
    const attacker = z || { ...p, team: 'red', isZombie: true, id: 'fake_zombie', x: p.x + 40, y: p.y };
    sim.applyDamage(p, p.maxHp * 2, attacker, false);
    assert.equal(p.downed, true);
    assert.equal(p.alive, true);
    assert.ok(p.bleedoutTimer > 29);
    assert.equal(sim.state.outbreak.downsThisRun, 1);
  });

  it('downed brawlers take no further damage', () => {
    const sim = quietOutbreak();
    const p = player(sim);
    const z = sim.state.brawlers.find((b) => b.isZombie) || { ...p, team: 'red', isZombie: true, id: 'fake_zombie' };
    sim.applyDamage(p, p.maxHp * 2, z, false);
    const res = sim.applyDamage(p, 5000, z, false);
    assert.equal(res.dealt, 0);
  });

  it('a teammate standing within 1.5 tiles revives in about 2.5 s', () => {
    const sim = quietOutbreak();
    const p = player(sim);
    const mate = squad(sim).find((b) => !b.isPlayer);
    const z = sim.state.brawlers.find((b) => b.isZombie) || { ...p, team: 'red', isZombie: true, id: 'fake_zombie' };
    sim.applyDamage(p, p.maxHp * 2, z, false);
    mate.x = p.x + 30;
    mate.y = p.y;
    step(mod, sim, 60 * 2);
    assert.equal(p.downed, true, 'still down at 2.0 s');
    step(mod, sim, 40);
    assert.equal(p.downed, false, 'revived by 2.6 s');
    assert.equal(p.hp, Math.round(p.maxHp * 0.4));
    assert.equal(sim.state.outbreak.revivesThisRun, 1);
  });

  it('a downed brawler bleeds out after 30 s and returns next round at half HP', () => {
    const sim = quietOutbreak();
    const p = player(sim);
    const z = sim.state.brawlers.find((b) => b.isZombie) || { ...p, team: 'red', isZombie: true, id: 'fake_zombie' };
    sim.applyDamage(p, p.maxHp * 2, z, false);
    step(mod, sim, 60 * 31);
    assert.equal(p.alive, false);
    assert.equal(p.downed, false);
    sim.state.outbreak.intermissionTimer = 0.01;
    step(mod, sim, 3);
    assert.equal(sim.state.outbreak.round, 2);
    assert.equal(p.alive, true);
    assert.equal(p.hp, Math.round(p.maxHp * 0.5));
  });

  it('Second Wind self-revives once at 40% HP', () => {
    const sim = quietOutbreak();
    const p = player(sim);
    p.rigMods = ['secondwind'];
    p.secondWindCharges = 1;
    const z = sim.state.brawlers.find((b) => b.isZombie) || { ...p, team: 'red', isZombie: true, id: 'fake_zombie' };
    sim.applyDamage(p, p.maxHp * 2, z, false);
    assert.equal(p.downed, true);
    assert.equal(p.secondWindCharges, 0);
    step(mod, sim, 75);
    assert.equal(p.downed, false);
    assert.equal(p.alive, true);
    assert.equal(p.hp, Math.round(p.maxHp * 0.4));
  });

  it('a squad wipe ends the match as a defeat', () => {
    const sim = quietOutbreak();
    const z = sim.state.brawlers.find((b) => b.isZombie) || { ...player(sim), team: 'red', isZombie: true, id: 'fake_zombie' };
    for (const b of squad(sim)) sim.applyDamage(b, b.maxHp * 2, z, false);
    step(mod, sim, 3);
    assert.equal(sim.state.phase, 'gameover');
    assert.equal(sim.state.winner, 'red');
    assert.match(sim.state.endReason, /Squad wiped on Round/);
    assert.equal(sim.state.outbreak.squadWiped, true);
  });
});

describe('Dead Circuit: Salvage, Surge and rounds', () => {
  it('pays Salvage per hit and per kill', () => {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    o.salvage = 0;
    const p = player(sim);
    const z = addZombie(sim);
    z.hp = 100000;
    z.maxHp = 100000;
    sim.applyDamage(z, 100, p, false);
    assert.equal(o.salvage, 10);
    sim.applyDamage(z, 100000, p, false);
    assert.equal(o.salvage, 10 + 10 + 50);
  });

  it('pays 100 for a brute and 250 for a boss', () => {
    for (const [arch, pay] of [['brute', 100], ['boss', 250]]) {
      const sim = quietOutbreak();
      const o = sim.state.outbreak;
      o.salvage = 0;
      const p = player(sim);
      const z = addZombie(sim, arch);
      z.hp = 100000;
      sim.applyDamage(z, 100000, p, false);
      assert.equal(o.salvage, 10 + pay);
    }
  });

  it('Double Salvage doubles income', () => {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    o.salvage = 0;
    o.doubleSalvageTimer = 10;
    const p = player(sim);
    const z = addZombie(sim);
    z.hp = 100000;
    sim.applyDamage(z, 100, p, false);
    assert.equal(o.salvage, 20);
  });

  it('drops a Surge at the pity limit of 60 kills', () => {
    const sim = quietOutbreak();
    const o = sim.state.outbreak;
    const p = player(sim);
    let kills = 0;
    for (let i = 0; i < 60; i++) {
      const z = addZombie(sim);
      z.hp = 1000;
      sim.applyDamage(z, 5000, p, false);
      kills++;
      step(mod, sim, 1);
      if (o.supplyDrops.length > 0) break;
    }
    assert.ok(o.supplyDrops.length > 0, 'a Surge dropped within ' + kills + ' kills');
  });

  it('every fifth round is a Frenzy of fast runners, every tenth adds a boss', () => {
    const sim = quietOutbreak();
    sim.prepareOutbreakRound(5);
    const o = sim.state.outbreak;
    assert.equal(o.roundType, 'frenzy');
    assert.equal(o.totalRoundZombies, 20); // clamp(round((6 + 2.2*5 + 0.12*25) * 1), 6, 60)
    for (const q of sim.outbreakBreachQueues) for (const a of q) assert.equal(a, 'runner');

    sim.prepareOutbreakRound(10);
    assert.equal(o.roundType, 'boss');
    assert.ok(sim.outbreakBreachQueues.some((q) => q.includes('boss')));
  });

  it('never exceeds the max-alive cap', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 21 }));
    sim.prepareOutbreakRound(12);
    let maxSeen = 0;
    for (let i = 0; i < 60 * 40; i++) {
      // keep the squad alive so the run continues
      for (const b of sim.state.brawlers) if (b.team === 'blue') b.hp = b.maxHp;
      sim.step(mod.FIXED_DT, neutralInput());
      maxSeen = Math.max(maxSeen, zombies(sim).length);
    }
    assert.ok(maxSeen <= 22, 'max alive ' + maxSeen + ' (cap is 10 + 12)');
    assert.ok(maxSeen >= 10, 'the round actually spawned ' + maxSeen);
  });

  it('clearing a round starts an intermission that can be skipped', () => {
    const sim = skipCountdown(startMatch(mod, { mode: 'outbreak', seed: 31 }));
    const o = sim.state.outbreak;
    sim.outbreakBreachQueues.forEach((q) => (q.length = 0));
    for (const b of sim.state.brawlers) if (b.isZombie) b.alive = false;
    step(mod, sim, 2);
    assert.equal(o.round, 1);
    assert.ok(o.intermissionTimer > 8);
    assert.equal(sim.skipOutbreakIntermission(), true);
    step(mod, sim, 2);
    assert.equal(o.round, 2);
    assert.equal(sim.skipOutbreakIntermission(), false, 'nothing to skip mid-round');
  });
});
