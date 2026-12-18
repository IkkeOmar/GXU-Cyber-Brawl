// Determinism: the same seed and the same input log must produce the same state hash,
// for every mode. This is what makes replays and bug reports possible.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadSim, neutralInput, makeRng } from './helpers.mjs';

let mod;
before(async () => {
  mod = await loadSim();
});

const MODES = ['core_grab', 'bounty', 'control', 'horde', 'outbreak'];
const TICKS = 1500;

function makeInputLog(seed) {
  const rng = makeRng(seed);
  const log = [];
  for (let i = 0; i < TICKS; i++) {
    log.push(
      neutralInput({
        moveX: Math.round(rng() * 2 - 1),
        moveY: Math.round(rng() * 2 - 1),
        aimAngle: (rng() - 0.5) * Math.PI * 2,
        aimX: rng() * 2 - 1,
        aimY: rng() * 2 - 1,
        isAiming: true,
        attackPressed: rng() < 0.5,
        attackJustPressed: rng() < 0.2,
        superJustPressed: rng() < 0.05,
        flashJustPressed: rng() < 0.03,
        gadgetJustPressed: rng() < 0.05,
        interactPressed: rng() < 0.3,
        interactJustPressed: rng() < 0.1,
      })
    );
  }
  return log;
}

function run(mode, seed, log) {
  const sim = new mod.Simulation();
  const bm = new mod.BotManager();
  sim.startMatch({
    playerClassId: 'hazard',
    playerGadgetId: 'hazard_burnmode',
    teamSize: 3,
    mapId: 'cavern',
    mode,
    difficulty: 'normal',
    botComp: 'balanced',
    seed,
  });
  bm.reset(sim);
  const hashes = [];
  for (let i = 0; i < log.length; i++) {
    const inputs = bm.update(sim, mod.FIXED_DT);
    sim.step(mod.FIXED_DT, log[i], inputs);
    if (i % 300 === 299) hashes.push(sim.getStateHash());
  }
  return hashes;
}

describe('Determinism: seed + input log replays identically', () => {
  for (const mode of MODES) {
    it(mode + ': two runs match at every checkpoint', () => {
      const log = makeInputLog(77);
      const a = run(mode, 12345, log);
      const b = run(mode, 12345, log);
      assert.ok(a.length >= 5);
      assert.deepEqual(a, b);
    });

    it(mode + ': a different seed diverges', () => {
      const log = makeInputLog(78);
      const a = run(mode, 12345, log);
      const b = run(mode, 54321, log);
      assert.notDeepEqual(a, b);
    });
  }

  // The simulation on its own (no bots) must be deterministic today; the bot-driven runs above
  // additionally require the AI to take its randomness from sim.rng.
  for (const mode of MODES) {
    it(mode + ': simulation alone replays identically without bots', () => {
      const log = makeInputLog(91);
      const runSolo = () => {
        const sim = new mod.Simulation();
        sim.startMatch({ playerClassId: 'hazard', playerGadgetId: 'hazard_burnmode', teamSize: 3, mapId: 'cavern', mode, difficulty: 'normal', botComp: 'balanced', seed: 999 });
        const hashes = [];
        for (let i = 0; i < log.length; i++) {
          sim.step(mod.FIXED_DT, log[i]);
          if (i % 300 === 299) hashes.push(sim.getStateHash());
        }
        return hashes;
      };
      assert.deepEqual(runSolo(), runSolo());
    });
  }

  it('the state hash changes as the match advances', () => {
    const log = makeInputLog(79);
    const sim = new mod.Simulation();
    sim.startMatch({ playerClassId: 'brawler', playerGadgetId: 'brawler_grapple', teamSize: 1, mapId: 'void', mode: 'core_grab', difficulty: 'easy', botComp: 'balanced', seed: 5 });
    const h0 = sim.getStateHash();
    for (let i = 0; i < 200; i++) sim.step(mod.FIXED_DT, log[i]);
    assert.notEqual(h0, sim.getStateHash());
  });
});
