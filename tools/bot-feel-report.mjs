#!/usr/bin/env node
/**
 * Bot-feel report — turns "the bots must feel different" into numbers.
 *
 * Runs headless matches (PvP, Cyber Horde, Dead Circuit) with a scripted human-proxy player and
 * measures, per species:
 *   - teammates / PvP bots: reaction time, aim error at first shot and while tracking, target
 *     jitter, idle time, stuck episodes, kill steals on player-engaged enemies, leash distance,
 *     revive latency and success, callout rate and spacing;
 *   - zombies: speed relative to the player, strafing, lunge tells, encirclement, threat per zombie.
 * Every metric is compared with the targets from docs/research/DIGEST.md ("Bot feel").
 *
 *   node tools/bot-feel-report.mjs [--modes core_grab,horde,outbreak] [--matches 3] [--json out.json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const MODES = opt('modes', 'core_grab,horde,outbreak').split(',');
const MATCHES = Number(opt('matches', '3'));
const JSON_OUT = opt('json', '');
const TICK = 1 / 60;
const DEG = 180 / Math.PI;

const TARGETS = {
  reactionMean: [0.28, 0.5],
  reactionSdMin: 0.04,
  firstShotErrDeg: [3, 10],
  switchesPerMinMax: 14,
  jitterMax: 0.12,
  idleMax: 0.1,
  stuckMax: 0,
  stealMax: 0.15,
  leashFarMax: 0.35,
  reviveSuccessMin: 0.6,
  reviveSecMax: 9,
  calloutsPerMin: [0.5, 6],
  calloutGapMinSec: 7.5,
  zombieSpeedRatio: [0.55, 0.8],
  zombieStrafeMax: 0.2,
  lungeTellMinSec: 0.5,
  encircleBothSidesMin: 0.4,
};

const stats = (arr) => {
  if (!arr.length) return { n: 0, mean: 0, sd: 0, p50: 0, p95: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, mean, sd, p50: q(0.5), p95: q(0.95) };
};

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function los(grid, ax, ay, bx, by, tile) {
  const dx = bx - ax;
  const dy = by - ay;
  const steps = Math.ceil(Math.hypot(dx, dy) / (tile * 0.5));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const c = Math.floor((ax + dx * t) / tile);
    const r = Math.floor((ay + dy * t) / tile);
    const row = grid[r];
    if (!row) continue;
    const v = row[c];
    if (v === 1 || v === 2) return false;
  }
  return true;
}

/** A scripted stand-in for a human player: fights the nearest visible enemy, revives downed allies. */
function makeHumanProxy(mod, noise) {
  let strafeSign = 1;
  let strafeFlipAt = 0;
  let aimNoise = 0;
  return function input(sim, tick) {
    const st = sim.state;
    const me = st.brawlers.find((b) => b.isPlayer);
    const out = {
      moveX: 0, moveY: 0, aimX: 0, aimY: -1, aimAngle: -Math.PI / 2, isAiming: false,
      attackPressed: false, attackJustPressed: false, superPressed: false, superJustPressed: false,
      flashJustPressed: false, gadgetJustPressed: false, interactPressed: false, interactJustPressed: false,
      autoAim: false,
    };
    if (!me || !me.alive || me.downed) return out;
    const tile = mod.MAPS[st.mapId].tileSize;
    const range = mod.CLASSES[me.classId].rangeTiles * tile;

    const downedAlly = st.brawlers
      .filter((b) => b.team === me.team && b.id !== me.id && b.downed)
      .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y))[0];

    let target = null;
    let best = Infinity;
    for (const b of st.brawlers) {
      if (b.team === me.team || !b.alive || b.downed) continue;
      const d = Math.hypot(b.x - me.x, b.y - me.y);
      const visible = los(st.grid, me.x, me.y, b.x, b.y, tile);
      const score = d + (visible ? 0 : 400);
      if (score < best) { best = score; target = b; }
    }

    const closeThreat = target && Math.hypot(target.x - me.x, target.y - me.y) < 3 * tile;
    if (downedAlly && !closeThreat) {
      const dx = downedAlly.x - me.x;
      const dy = downedAlly.y - me.y;
      const d = Math.hypot(dx, dy);
      if (d > tile * 0.9) { out.moveX = dx / d; out.moveY = dy / d; }
      out.aimAngle = Math.atan2(dy, dx);
      out.aimX = Math.cos(out.aimAngle);
      out.aimY = Math.sin(out.aimAngle);
      return out;
    }
    if (!target) return out;

    const dx = target.x - me.x;
    const dy = target.y - me.y;
    const d = Math.hypot(dx, dy);
    const bearing = Math.atan2(dy, dx);
    if (tick % 20 === 0) aimNoise = (noise() - 0.5) * 0.12;
    out.aimAngle = bearing + aimNoise;
    out.aimX = Math.cos(out.aimAngle);
    out.aimY = Math.sin(out.aimAngle);
    out.isAiming = true;

    if (tick >= strafeFlipAt) {
      strafeSign = noise() > 0.5 ? 1 : -1;
      strafeFlipAt = tick + 40 + Math.floor(noise() * 50);
    }
    const px = -Math.sin(bearing) * strafeSign;
    const py = Math.cos(bearing) * strafeSign;
    const lowHp = me.hp / me.maxHp < 0.3;
    let mx = px * 0.8;
    let my = py * 0.8;
    if (d > range * 0.85) { mx += dx / d; my += dy / d; }
    else if (d < range * 0.45) { mx -= (dx / d) * 0.9; my -= (dy / d) * 0.9; }
    if (lowHp) { mx -= (dx / d) * 1.4; my -= (dy / d) * 1.4; }
    const m = Math.hypot(mx, my) || 1;
    out.moveX = mx / m;
    out.moveY = my / m;

    const visible = los(st.grid, me.x, me.y, target.x, target.y, tile);
    if (visible && d <= range * 1.05) {
      out.attackPressed = true;
      out.attackJustPressed = tick % 6 === 0;
    }
    if (me.superCharge >= 1 && d <= range * 1.1) { out.superPressed = true; out.superJustPressed = true; }
    if (me.gadget.cooldown <= 0 && d <= range * 1.2 && tick % 90 === 0) { out.gadgetJustPressed = true; }
    return out;
  };
}

async function bundle() {
  const esbuild = await import('esbuild');
  const entry = path.join(os.tmpdir(), 'bot-feel-entry-' + process.pid + '.ts');
  const lines = [
    "export { Simulation, FIXED_DT } from '" + path.join(ROOT, 'src/core/Simulation.ts') + "';",
    "export { BotManager } from '" + path.join(ROOT, 'src/ai/BotManager.ts') + "';",
    "export { MAPS, TILE_SIZE } from '" + path.join(ROOT, 'src/data/maps.ts') + "';",
    "export { CLASSES } from '" + path.join(ROOT, 'src/data/classes.ts') + "';",
  ];
  fs.writeFileSync(entry, lines.join('\n'));
  const out = path.join(os.tmpdir(), 'bot-feel-bundle-' + process.pid + '.mjs');
  await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return out;
}

async function runMatch(mod, mode, seed) {
  const sim = new mod.Simulation();
  const bm = new mod.BotManager();
  let s = seed >>> 0;
  const noise = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const config = {
    playerClassId: 'brawler',
    playerGadgetId: 'brawler_grapple',
    teamSize: 3,
    mapId: 'cavern',
    mode,
    difficulty: 'normal',
    botComp: 'balanced',
    seed,
  };
  sim.startMatch(config);
  bm.reset(sim);
  const proxy = makeHumanProxy(mod, noise);

  const m = {
    reactions: [], firstShotErr: [], errAt: { 0.2: [], 0.5: [], 1: [], 2: [] }, settledZero: 0, settledN: 0,
    switches: 0, dwells: [], idleCombat: 0, combatTicks: 0, stuck: 0,
    steals: 0, botKillsOnPlayerEngaged: 0, botTeamDamage: 0, playerDamage: 0,
    leash: [], downs: 0, revives: 0, reviveSec: [], bleedouts: 0, callouts: [], calloutGaps: [],
    zStrafe: [], zLungeTells: [], zLunges: 0, encircleGap: [], encircleBoth: 0, encircleN: 0, playerSpeeds: [], zFlips: 0, zStrafeTicks: 0,
    zDamagePerMin: [], breachesOpened: 0, planksTorn: 0, ticks: 0,
  };
  const bot = new Map();
  const zTrack = new Map();
  const dmg = new Map();
  const downAt = new Map();
  const calloutLast = new Map();
  const stuckTrack = new Map();

  const origDamage = sim.applyDamage.bind(sim);
  // Simulation.applyDamage(target, rawAmount, attacker, isSuper?, popupColorOverride?)
  sim.applyDamage = (target, rawAmount, attacker, ...rest) => {
    if (!target || !attacker) return origDamage(target, rawAmount, attacker, ...rest);
    const before = target.hp;
    const res = origDamage(target, rawAmount, attacker, ...rest);
    if (!attacker || !target) return res;
    let rec = dmg.get(target.id);
    if (!rec) { rec = { lastPlayerTick: -1e9, playerTotal: 0, lastAttacker: null }; dmg.set(target.id, rec); }
    rec.lastAttacker = attacker.id;
    const dealt = Math.max(0, before - target.hp);
    if (attacker.isPlayer) {
      rec.lastPlayerTick = m.ticks;
      rec.playerTotal += dealt;
      m.playerDamage += dealt;
    } else if (attacker.team === 'blue' && !attacker.isZombie) {
      m.botTeamDamage += dealt;
    }
    if (attacker.isZombie) {
      const z = zTrack.get(attacker.id);
      if (z) z.damage += dealt;
    }
    return res;
  };
  const origEmit = sim.emitEvent.bind(sim);
  sim.emitEvent = (ev) => {
    if (ev && ev.type === 'callout') {
      m.callouts.push(ev);
      const last = calloutLast.get(ev.brawlerId);
      if (last !== undefined) m.calloutGaps.push((m.ticks - last) * TICK);
      calloutLast.set(ev.brawlerId, m.ticks);
    }
    origEmit(ev);
  };

  const maxTicks = mode === 'core_grab' ? 12000 : 20000;
  const prevAlive = new Map();
  const prevDowned = new Map();
  const prevBreach = new Map();

  while (sim.state.phase !== 'gameover' && m.ticks < maxTicks) {
    const inputs = bm.update(sim, mod.FIXED_DT);
    const playerInput = proxy(sim, m.ticks);
    sim.step(mod.FIXED_DT, playerInput, inputs);
    m.ticks++;
    if (sim.state.phase !== 'playing') continue;
    const st = sim.state;
    const tile = mod.MAPS[st.mapId].tileSize;
    const player = st.brawlers.find((b) => b.isPlayer);
    const byId = new Map(st.brawlers.map((b) => [b.id, b]));

    for (const b of st.brawlers) {
      const wasAlive = prevAlive.get(b.id) ?? true;
      const wasDowned = prevDowned.get(b.id) ?? false;

      if (wasAlive && !b.alive && !b.downed) {
        const rec = dmg.get(b.id);
        if (rec && rec.lastAttacker) {
          const killer = byId.get(rec.lastAttacker);
          if (killer && killer.team === 'blue' && !killer.isPlayer && !killer.isZombie) {
            const engaged = m.ticks - rec.lastPlayerTick <= 60 && rec.playerTotal >= 0.4 * b.maxHp;
            if (engaged) { m.botKillsOnPlayerEngaged++; m.steals++; }
          }
        }
      }

      if (!wasDowned && b.downed) { m.downs++; downAt.set(b.id, m.ticks); }
      if (wasDowned && !b.downed) {
        const t0 = downAt.get(b.id);
        if (b.alive) { m.revives++; if (t0 !== undefined) m.reviveSec.push((m.ticks - t0) * TICK); }
        else m.bleedouts++;
      }
      prevDowned.set(b.id, b.downed);
      prevAlive.set(b.id, b.alive);

      if (b.isPlayer) {
        if (b.alive && !b.downed && (b.jumpAirTimer ?? 0) <= 0) m.playerSpeeds.push(Math.hypot(b.x - b.prevX, b.y - b.prevY) / TICK);
        continue;
      }
      const inp = inputs.get(b.id);

      if (b.isZombie) {
        let z = zTrack.get(b.id);
        if (!z) { z = { speeds: [], damage: 0, born: m.ticks, lastX: b.x, lastY: b.y, still: 0, fast: 0, told: 0 }; zTrack.set(b.id, z); }
        if (!b.alive || b.stunTimer > 0 || (b.jumpAirTimer ?? 0) > 0) { z.lastX = b.x; z.lastY = b.y; continue; }
        const v = Math.hypot(b.x - z.lastX, b.y - z.lastY) / TICK;
        z.lastX = b.x; z.lastY = b.y;
        z.speeds.push(v);
        if (z.speeds.length % 60 === 0) z.speeds.sort((a, c) => a - c);
        const med = z.speeds[Math.floor(z.speeds.length / 2)] || 0;
        if (z.speeds.length > 60 && med > 20) {
          if (v > med * 1.7) { z.fast++; z.still = 0; }
          else if (v < med * 0.5) { z.still++; z.fast = 0; }
          else { z.still = 0; z.fast = 0; }
          if (z.fast >= 9) { m.zLunges++; if (z.told >= 18) m.zLungeTells.push(z.told * TICK); z.told = 0; z.fast = -30; }
          if (z.still >= 18) z.told = z.still;
        }
        // Strafing = lateral movement while the zombie can see its prey and is close enough to
        // attack directly. Pathing around a wall is not strafing, so those ticks are skipped.
        const prey = player && player.alive ? player : st.brawlers.find((x) => x.team === 'blue' && x.alive && !x.downed);
        if (prey && v > 20) {
          const bx = prey.x - b.x; const by = prey.y - b.y;
          const bl = Math.hypot(bx, by) || 1;
          if (bl < 4 * tile && los(st.grid, b.x, b.y, prey.x, prey.y, tile)) {
            const mx = b.x - b.prevX; const my = b.y - b.prevY;
            const ml = Math.hypot(mx, my) || 1;
            const along = (mx * bx + my * by) / (ml * bl);
            const lateral = (mx * -by + my * bx) / (ml * bl);
            m.zStrafe.push(Math.abs(lateral));
            const sign = lateral >= 0 ? 1 : -1;
            if (z.lastLateral !== undefined && sign !== z.lastLateral && Math.abs(lateral) > 0.5) z.flips = (z.flips || 0) + 1;
            z.lastLateral = sign;
            z.strafeTicks = (z.strafeTicks || 0) + 1;
          }
        }
        continue;
      }

      let rec = bot.get(b.id);
      if (!rec) { rec = { targetId: null, acquiredAt: 0, fired: false, dwellStart: 0 }; bot.set(b.id, rec); }
      const tid = b.aiDebug?.targetId ?? null;
      if (tid !== rec.targetId) {
        if (rec.targetId !== null) {
          m.switches++;
          m.dwells.push((m.ticks - rec.dwellStart) * TICK);
        }
        rec.targetId = tid;
        rec.acquiredAt = m.ticks;
        rec.fired = false;
        rec.dwellStart = m.ticks;
      }
      const target = tid ? byId.get(tid) : null;
      if (b.alive && target && target.alive && inp) {
        const bearing = Math.atan2(target.y - b.y, target.x - b.x);
        const err = angleDiff(inp.aimAngle, bearing) * DEG;
        const since = (m.ticks - rec.acquiredAt) * TICK;
        if (!rec.fired && inp.attackPressed) {
          rec.fired = true;
          m.reactions.push(since);
          m.firstShotErr.push(err);
        }
        for (const k of Object.keys(m.errAt)) {
          if (Math.abs(since - Number(k)) < TICK) m.errAt[k].push(err);
        }
        if (since >= 2) { m.settledN++; if (err < 0.25) m.settledZero++; }
        m.combatTicks++;
        const moving = Math.hypot(inp.moveX, inp.moveY) > 0.05;
        if (!moving && !inp.attackPressed && !inp.superPressed && !inp.gadgetJustPressed) m.idleCombat++;
      }
      if (player && b.team === player.team && b.alive) {
        m.leash.push(Math.hypot(b.x - player.x, b.y - player.y) / tile);
      }
      let tr = stuckTrack.get(b.id);
      if (!tr) { tr = { ax: b.x, ay: b.y, wish: 0, reported: false }; stuckTrack.set(b.id, tr); }
      if (!b.alive || b.stunTimer > 0 || (b.jumpAirTimer ?? 0) > 0 || !inp) { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; }
      else if (Math.hypot(inp.moveX, inp.moveY) > 0.25) {
        tr.wish++;
        if (Math.hypot(b.x - tr.ax, b.y - tr.ay) >= 14) { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; }
        else if (tr.wish >= 120 && !tr.reported) { tr.reported = true; m.stuck++; }
      } else { tr.ax = b.x; tr.ay = b.y; tr.wish = 0; tr.reported = false; }
    }

    if (player && player.alive && m.ticks % 30 === 0) {
      const near = st.brawlers.filter((z) => z.isZombie && z.alive && Math.hypot(z.x - player.x, z.y - player.y) < 5 * tile);
      if (near.length >= 4) {
        const ang = near.map((z) => Math.atan2(z.y - player.y, z.x - player.x)).sort((a, c) => a - c);
        let gap = 0;
        for (let i = 0; i < ang.length; i++) {
          const next = i + 1 < ang.length ? ang[i + 1] : ang[0] + Math.PI * 2;
          gap = Math.max(gap, next - ang[i]);
        }
        m.encircleGap.push(gap * DEG);
        m.encircleN++;
        if (gap * DEG < 180) m.encircleBoth++;
      }
    }

    if (st.outbreak) {
      for (const br of st.outbreak.breaches) {
        const prev = prevBreach.get(br.id);
        if (prev !== undefined && prev > 0 && br.planks < prev) m.planksTorn += prev - br.planks;
        if (prev !== undefined && prev > 0 && br.planks === 0) m.breachesOpened++;
        prevBreach.set(br.id, br.planks);
      }
    }
  }

  const minutes = (m.ticks * TICK) / 60;
  // Reference speed: the median speed the scripted player actually moves at, so the ratio is
  // "how fast is a zombie next to a moving player", not a comparison of class stat blocks.
  m.playerSpeeds.sort((a, c) => a - c);
  const playerSpeed = m.playerSpeeds[Math.floor(m.playerSpeeds.length / 2)] || mod.CLASSES.brawler.moveSpeed;
  const zRatios = [];
  let flips = 0;
  let strafeTicks = 0;
  for (const z of zTrack.values()) {
    flips += z.flips || 0;
    strafeTicks += z.strafeTicks || 0;
  }
  for (const z of zTrack.values()) {
    z.speeds.sort((a, c) => a - c);
    const med = z.speeds[Math.floor(z.speeds.length / 2)] || 0;
    if (z.speeds.length > 120) zRatios.push(med / playerSpeed);
    const lifeMin = ((m.ticks - z.born) * TICK) / 60;
    if (lifeMin > 0.05) m.zDamagePerMin.push(z.damage / lifeMin);
  }
  return {
    mode, seed, minutes, ticks: m.ticks, endReason: sim.state.endReason, phase: sim.state.phase,
    reaction: stats(m.reactions), firstShotErr: stats(m.firstShotErr),
    errAt: Object.fromEntries(Object.entries(m.errAt).map(([k, v]) => [k, stats(v).mean])),
    settledZeroFrac: m.settledN ? m.settledZero / m.settledN : 0,
    switchesPerMin: m.switches / Math.max(0.1, minutes),
    jitter: m.dwells.length ? m.dwells.filter((d) => d < 1).length / m.dwells.length : 0,
    idleFrac: m.combatTicks ? m.idleCombat / m.combatTicks : 0,
    stuck: m.stuck,
    steals: m.steals, botKillsOnPlayerEngaged: m.botKillsOnPlayerEngaged,
    botDamageShare: m.botTeamDamage / Math.max(1, m.botTeamDamage + m.playerDamage),
    leashMean: m.leash.length ? m.leash.reduce((a, b) => a + b, 0) / m.leash.length : 0,
    leashFarFrac: m.leash.filter((d) => d > 8).length / Math.max(1, m.leash.length),
    downs: m.downs, revives: m.revives, bleedouts: m.bleedouts, reviveSec: stats(m.reviveSec),
    calloutsPerMin: m.callouts.length / Math.max(0.1, minutes),
    calloutGapMin: m.calloutGaps.length ? Math.min(...m.calloutGaps) : null,
    zombieSpeedRatio: stats(zRatios), zombieStrafe: stats(m.zStrafe).mean,
    zombieLateralFlipsPerSec: strafeTicks ? flips / (strafeTicks * TICK) : 0, playerSpeed,
    lungeTells: stats(m.zLungeTells), lunges: m.zLunges,
    encircleGap: stats(m.encircleGap), encircleBothFrac: m.encircleN ? m.encircleBoth / m.encircleN : 0,
    zombieDamagePerMin: stats(m.zDamagePerMin),
    breachesOpened: m.breachesOpened, planksTorn: m.planksTorn,
  };
}

function judge(r) {
  const out = [];
  const ok = (name, pass, detail) => out.push({ name, pass, detail });
  const inRange = (v, range) => v >= range[0] && v <= range[1];
  if (r.reaction.n > 5) {
    ok('reaction time mean (s)', inRange(r.reaction.mean, TARGETS.reactionMean), r.reaction.mean.toFixed(3));
    ok('reaction time varies (sd)', r.reaction.sd >= TARGETS.reactionSdMin, r.reaction.sd.toFixed(3));
  }
  if (r.firstShotErr.n > 5) ok('aim error at first shot (deg)', inRange(r.firstShotErr.mean, TARGETS.firstShotErrDeg), r.firstShotErr.mean.toFixed(2));
  ok('aim never settles to zero (frac <0.25deg after 2s)', r.settledZeroFrac < 0.2, r.settledZeroFrac.toFixed(2));
  ok('target switches per minute', r.switchesPerMin <= TARGETS.switchesPerMinMax, r.switchesPerMin.toFixed(1));
  ok('target jitter (dwells <1s)', r.jitter <= TARGETS.jitterMax, r.jitter.toFixed(2));
  ok('idle fraction in combat', r.idleFrac <= TARGETS.idleMax, r.idleFrac.toFixed(2));
  ok('stuck episodes', r.stuck <= TARGETS.stuckMax, String(r.stuck));
  if (r.mode !== 'core_grab') {
    if (r.botKillsOnPlayerEngaged > 0) ok('kill steals on player-engaged enemies', r.steals / r.botKillsOnPlayerEngaged <= TARGETS.stealMax, r.steals + '/' + r.botKillsOnPlayerEngaged);
    ok('teammates stay leashed (frac >8 tiles)', r.leashFarFrac <= TARGETS.leashFarMax, r.leashFarFrac.toFixed(2));
    if (r.downs > 0) {
      ok('revive success', r.revives / r.downs >= TARGETS.reviveSuccessMin, r.revives + '/' + r.downs);
      if (r.reviveSec.n) ok('revive time (s)', r.reviveSec.mean <= TARGETS.reviveSecMax, r.reviveSec.mean.toFixed(1));
    }
    ok('callouts per minute', inRange(r.calloutsPerMin, TARGETS.calloutsPerMin), r.calloutsPerMin.toFixed(2));
    if (r.calloutGapMin !== null) ok('callout spacing (s)', r.calloutGapMin >= TARGETS.calloutGapMinSec, r.calloutGapMin.toFixed(1));
  }
  if (r.zombieSpeedRatio.n > 3) {
    ok('zombie speed vs player', inRange(r.zombieSpeedRatio.mean, TARGETS.zombieSpeedRatio), r.zombieSpeedRatio.mean.toFixed(2));
    ok('zombies do not strafe', r.zombieStrafe <= TARGETS.zombieStrafeMax, r.zombieStrafe.toFixed(2));
    if (r.lunges > 0) ok('lunge tell before burst (s)', r.lungeTells.n === 0 || r.lungeTells.mean >= TARGETS.lungeTellMinSec, r.lungeTells.n ? r.lungeTells.mean.toFixed(2) : 'no tells');
    if (r.encircleGap.n > 3) ok('horde surrounds (both sides frac)', r.encircleBothFrac >= TARGETS.encircleBothSidesMin, r.encircleBothFrac.toFixed(2) + ' gap ' + r.encircleGap.mean.toFixed(0) + 'deg');
  }
  return out;
}

const bundlePath = await bundle();
const mod = await import(pathToFileURL(bundlePath).href);
const report = { when: new Date().toISOString(), targets: TARGETS, modes: {} };
let failed = 0;
for (const mode of MODES) {
  const runs = [];
  for (let i = 0; i < MATCHES; i++) runs.push(await runMatch(mod, mode, 1000 + i * 77));
  const r = runs[0];
  const checks = judge(r);
  report.modes[mode] = { runs, checks };
  console.log('\n== ' + mode + ' (' + MATCHES + ' match(es), ' + r.minutes.toFixed(1) + ' min, end: ' + r.endReason + ') ==');
  for (const c of checks) {
    if (!c.pass) failed++;
    console.log('  ' + (c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + ': ' + c.detail);
  }
  console.log('  bot damage share ' + (r.botDamageShare * 100).toFixed(0) + '%  leash ' + r.leashMean.toFixed(1) + ' tiles  ' +
    'revives ' + r.revives + '/' + r.downs + '  zombie dmg/min ' + r.zombieDamagePerMin.mean.toFixed(0));
}
if (JSON_OUT) {
  fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2));
  console.log('\nwrote ' + JSON_OUT);
}
console.log(failed ? '\n' + failed + ' check(s) failed.' : '\nAll bot-feel checks passed.');
process.exit(failed ? 1 : 0);
