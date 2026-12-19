// Input fuzzing: random and adversarial input streams must never break the simulation's invariants.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadSim, neutralInput, makeRng } from './helpers.mjs';

let mod;
before(async () => {
  mod = await loadSim();
});

const MODES = ['core_grab', 'bounty', 'control', 'horde', 'outbreak'];
const PHASES = new Set(['lobby', 'countdown', 'playing', 'gameover']);
const TICKS = 1200;

function randomInput(rng, chaotic) {
  const input = neutralInput({
    moveX: rng() * 2 - 1,
    moveY: rng() * 2 - 1,
    aimAngle: (rng() - 0.5) * Math.PI * 4,
    aimX: rng() * 4 - 2,
    aimY: rng() * 4 - 2,
    isAiming: rng() < 0.7,
    attackPressed: rng() < 0.6,
    attackJustPressed: rng() < 0.4,
    superPressed: rng() < 0.2,
    superJustPressed: rng() < 0.2,
    flashJustPressed: rng() < 0.2,
    gadgetJustPressed: rng() < 0.2,
    interactPressed: rng() < 0.5,
    interactJustPressed: rng() < 0.3,
    autoAim: rng() < 0.2,
  });
  if (chaotic) {
    const roll = rng();
    if (roll < 0.05) input.aimAngle = Number.NaN;
    else if (roll < 0.1) input.moveX = Number.POSITIVE_INFINITY;
    else if (roll < 0.15) input.moveY = Number.NEGATIVE_INFINITY;
    else if (roll < 0.2) input.aimX = Number.NaN;
    else if (roll < 0.25) input.aimY = Number.NaN;
    else if (roll < 0.3) input.moveX = 9999;
    else if (roll < 0.35) input.aimAngle = 1e9;
  }
  return input;
}

function checkInvariants(sim, label) {
  const s = sim.state;
  assert.ok(PHASES.has(s.phase), label + ': illegal phase ' + s.phase);
  for (const f of ['elapsed', 'matchTimeRemaining', 'blueScore', 'redScore', 'blueCountdownTimer', 'redCountdownTimer', 'screenShake', 'hitStopTimer']) {
    assert.ok(Number.isFinite(s[f]), label + ': state.' + f + ' = ' + s[f]);
  }
  assert.ok(s.matchTimeRemaining >= 0, label + ': negative match time');
  assert.ok(s.brawlers.length <= 80, label + ': brawler count ' + s.brawlers.length);
  assert.ok(s.projectiles.length <= 512, label + ': projectile count ' + s.projectiles.length);
  assert.ok(s.zones.length <= 256, label + ': zone count ' + s.zones.length);
  for (const b of s.brawlers) {
    for (const f of ['x', 'y', 'vx', 'vy', 'hp', 'maxHp', 'ammo', 'superCharge', 'aimAngle', 'fireCooldown', 'flashCooldown']) {
      assert.ok(Number.isFinite(b[f]), label + ': ' + b.id + '.' + f + ' = ' + b[f]);
    }
    assert.ok(b.hp >= 0 && b.hp <= b.maxHp + 0.001, label + ': ' + b.id + ' hp ' + b.hp + '/' + b.maxHp);
    assert.ok(b.fireCooldown >= 0 && b.flashCooldown >= 0, label + ': ' + b.id + ' negative cooldown');
    assert.ok(b.ammo >= 0 && b.ammo <= b.maxAmmo + 0.001, label + ': ' + b.id + ' ammo ' + b.ammo);
    const worldW = mod.MAPS[s.mapId].width * mod.TILE_SIZE;
    const worldH = mod.MAPS[s.mapId].height * mod.TILE_SIZE;
    assert.ok(b.x >= -1 && b.x <= worldW + 1, label + ': ' + b.id + ' x out of the arena ' + b.x);
    assert.ok(b.y >= -1 && b.y <= worldH + 1, label + ': ' + b.id + ' y out of the arena ' + b.y);
  }
  for (const p of s.projectiles) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy), label + ': projectile NaN');
  }
  if (s.outbreak) {
    const o = s.outbreak;
    assert.ok(Number.isFinite(o.salvage) && o.salvage >= 0, label + ': salvage ' + o.salvage);
    assert.ok(o.round >= 1, label + ': round ' + o.round);
    for (const br of o.breaches) {
      assert.ok(br.planks >= 0 && br.planks <= br.maxPlanks, label + ': planks ' + br.planks);
    }
  }
}

describe('Fuzz: random inputs keep every invariant', () => {
  for (const mode of MODES) {
    it(mode + ': 4 seeded random runs', () => {
      for (let seed = 1; seed <= 4; seed++) {
        const rng = makeRng(seed * 977);
        const sim = new mod.Simulation();
        const bm = new mod.BotManager();
        sim.startMatch({ playerClassId: ['brawler', 'medic', 'hunter', 'jester'][seed % 4], playerGadgetId: mod.DEFAULT_GADGET_BY_CLASS[['brawler', 'medic', 'hunter', 'jester'][seed % 4]], teamSize: 1 + (seed % 3), mapId: mod.MAP_ORDER[seed % 4], mode, difficulty: ['easy', 'normal', 'hard'][seed % 3], botComp: seed % 2 ? 'random' : 'balanced', seed });
        bm.reset(sim);
        for (let t = 0; t < TICKS; t++) {
          const inputs = bm.update(sim, mod.FIXED_DT);
          sim.step(mod.FIXED_DT, randomInput(rng, false), inputs);
          if (t % 10 === 0) checkInvariants(sim, mode + ' seed ' + seed + ' tick ' + t);
          if (sim.state.phase === 'gameover') break;
        }
        checkInvariants(sim, mode + ' seed ' + seed + ' end');
      }
    });

    it(mode + ': adversarial inputs (NaN, Infinity, huge values) cannot corrupt state', () => {
      for (let seed = 1; seed <= 3; seed++) {
        const rng = makeRng(seed * 4242);
        const sim = new mod.Simulation();
        const bm = new mod.BotManager();
        sim.startMatch({ playerClassId: 'glitcher', playerGadgetId: mod.DEFAULT_GADGET_BY_CLASS.glitcher, teamSize: 3, mapId: 'nexus', mode, difficulty: 'normal', botComp: 'balanced', seed });
        bm.reset(sim);
        for (let t = 0; t < TICKS; t++) {
          const inputs = bm.update(sim, mod.FIXED_DT);
          sim.step(mod.FIXED_DT, randomInput(rng, true), inputs);
          if (t % 10 === 0) checkInvariants(sim, mode + ' chaos seed ' + seed + ' tick ' + t);
          if (sim.state.phase === 'gameover') break;
        }
        checkInvariants(sim, mode + ' chaos seed ' + seed + ' end');
      }
    });
  }

  it('an idle player never breaks anything and the match still terminates', () => {
    for (const mode of MODES) {
      const sim = new mod.Simulation();
      const bm = new mod.BotManager();
      sim.startMatch({ playerClassId: 'mech', playerGadgetId: 'mech_bulwark', teamSize: 1, mapId: 'cavern', mode, difficulty: 'hard', botComp: 'balanced', seed: 9 });
      bm.reset(sim);
      let t = 0;
      while (sim.state.phase !== 'gameover' && t < 60 * 400) {
        const inputs = bm.update(sim, mod.FIXED_DT);
        sim.step(mod.FIXED_DT, neutralInput(), inputs);
        if (t % 30 === 0) checkInvariants(sim, mode + ' idle tick ' + t);
        t++;
      }
      assert.equal(sim.state.phase, 'gameover', mode + ': an idle solo player must eventually lose');
    }
  });
});
