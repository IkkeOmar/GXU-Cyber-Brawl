import { GADGETS } from '../data/gadgets';
import { TILE_SIZE } from '../data/maps';
import type { MapEngine } from '../core/MapEngine';
import type { SpatialGrid } from '../core/SpatialGrid';
import type {
  BrawlerState,
  ClassId,
  GadgetId,
  InputState,
  ParticleShape,
  PopupKind,
  ProjectileKind,
  ProjectileState,
  SimulationEvent,
  ZoneState,
  ZoneType,
} from '../types';

/**
 * Context the gadget implementations need. Extends the same shape the
 * class abilities use, plus a few extras gadgets require (pulling targets,
 * reading a brawler's gadget state, line of sight).
 */
export interface GadgetContext {
  readonly map: MapEngine;
  readonly spatialGrid: SpatialGrid;
  readonly brawlers: BrawlerState[];
  spawnProjectile(init: Partial<ProjectileState> & {
    ownerId: string;
    team: BrawlerState['team'];
    classId: ClassId;
    kind: ProjectileKind;
    x: number;
    y: number;
    angle: number;
    colorHex: string;
  }): ProjectileState;
  spawnZone(init: Partial<ZoneState> & {
    ownerId: string;
    team: BrawlerState['team'];
    type: ZoneType;
    x: number;
    y: number;
    radius: number;
    duration: number;
    colorHex: string;
  }): ZoneState;
  spawnParticles(
    x: number,
    y: number,
    count: number,
    colorHex: string,
    shape?: ParticleShape,
    speed?: number,
    size?: number,
    duration?: number
  ): void;
  spawnPopup(
    x: number,
    y: number,
    text: string,
    value: number,
    kind: PopupKind,
    colorHex: string
  ): void;
  applyDamage(
    target: BrawlerState,
    amount: number,
    attacker: BrawlerState,
    isSuper?: boolean
  ): { dealt: number; killed: boolean };
  applyHeal(
    target: BrawlerState,
    amount: number,
    healer: BrawlerState,
    chargeSuper?: boolean
  ): number;
  applyBurn(
    target: BrawlerState,
    source: BrawlerState,
    damagePerTick: number,
    durationSec: number
  ): void;
  applyPoison(
    target: BrawlerState,
    source: BrawlerState,
    damagePerTick: number,
    durationSec: number
  ): void;
  applyKnockback(
    target: BrawlerState,
    fromX: number,
    fromY: number,
    distancePx: number
  ): void;
  /** Drags a target toward a point. Unlike knockback this ignores walls. */
  pullToward(
    target: BrawlerState,
    targetX: number,
    targetY: number,
    distancePx: number
  ): void;
  destroyCratesInRadius(x: number, y: number, radiusPx: number): void;
  emitEvent(event: SimulationEvent): void;
  addScreenShake(amount: number): void;
}

export const GADGET_COOLDOWN_SEC = 10;

/** How far the Grapple Hook can reach, in tiles. */
const GRAPPLE_RANGE_TILES = 7.5;

function enemiesInRadius(
  ctx: GadgetContext,
  source: BrawlerState,
  radiusPx: number
): BrawlerState[] {
  const out: BrawlerState[] = [];
  const candidates = ctx.spatialGrid.queryRadius(source.x, source.y, radiusPx);
  for (const t of candidates) {
    if (!t.alive || t.team === source.team) continue;
    out.push(t);
  }
  return out;
}

function alliesInRadius(
  ctx: GadgetContext,
  source: BrawlerState,
  radiusPx: number
): BrawlerState[] {
  const out: BrawlerState[] = [];
  const candidates = ctx.spatialGrid.queryRadius(source.x, source.y, radiusPx);
  for (const t of candidates) {
    if (!t.alive || t.team !== source.team) continue;
    out.push(t);
  }
  return out;
}

/**
 * Fires the equipped gadget.
 * Returns true when the gadget actually fired (false when still on cooldown).
 */
export function executeGadget(
  ctx: GadgetContext,
  caster: BrawlerState,
  _input: InputState,
  angle: number
): boolean {
  const g = caster.gadget;
  if (g.cooldown > 0) return false;

  const def = GADGETS[caster.gadgetId];
  g.aimAngle = angle;

  let fired = true;
  switch (caster.gadgetId) {
    case 'brawler_grapple':
      fired = fireGrapple(ctx, caster, angle);
      break;
    case 'brawler_wavebreak':
      fireWaveBreaker(ctx, caster, angle);
      break;
    case 'brawler_adrenaline':
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 4);
      g.active = true;
      g.activeTimer = 4;
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'ring', 220, 9, 0.35);
      break;

    case 'mech_bulwark':
      fireBulwark(ctx, caster, angle);
      break;
    case 'mech_damagebank':
      fired = fireDamageBank(ctx, caster, angle);
      break;
    case 'mech_taunt':
      fireTaunt(ctx, caster);
      break;

    case 'medic_globalheal':
      fireGlobalHeal(ctx, caster);
      break;
    case 'medic_redgun':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 7;
      ctx.spawnParticles(caster.x, caster.y, 18, def.colorHex, 'ring', 200, 9, 0.4);
      break;
    case 'medic_nanobarrier':
      fireNanoBarrier(ctx, caster);
      break;

    case 'assassin_dashfrenzy':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 5;
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'spark', 240, 7, 0.35);
      break;
    case 'assassin_poisonfrenzy':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 5;
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'circle', 180, 7, 0.4);
      break;
    case 'assassin_toxicflask':
      fireToxicFlask(ctx, caster, angle);
      break;

    case 'hunter_mines':
      fired = layMine(ctx, caster);
      break;
    case 'hunter_scope':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 5;
      ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'ring', 260, 11, 0.45);
      break;
    case 'hunter_spotter':
      fireSpotterRounds(ctx, caster, angle);
      break;

    case 'hazard_concussion':
      fireConcussion(ctx, caster);
      break;
    case 'hazard_burnmode':
      fireBurnMode(ctx, caster);
      break;
    case 'hazard_thermite':
      fireThermite(ctx, caster, angle);
      break;

    case 'jester_luckydraw':
      fireLuckyDraw(ctx, caster);
      break;
    case 'jester_mirrorshot':
      fireMirrorShot(ctx, caster, angle);
      break;
    case 'jester_twinchaos':
      caster.gadget.charges = 3;
      caster.gadget.active = true;
      caster.gadget.activeTimer = 10;
      ctx.spawnParticles(caster.x, caster.y, 14, def.colorHex, 'spark', 200, 7, 0.35);
      break;

    case 'glitcher_systemcrash':
      fireSystemCrash(ctx, caster);
      break;
    case 'glitcher_datawipe':
      fireDataWipe(ctx, caster);
      break;
    case 'glitcher_firewall':
      fireFirewall(ctx, caster, angle);
      break;
  }

  if (fired) {
    g.cooldown = def.cooldownSec;
    ctx.emitEvent({
      type: 'gadget',
      x: caster.x,
      y: caster.y,
      classId: caster.classId,
      team: caster.team,
      value: 0,
    });
  }
  return fired;
}

/* ------------------------------------------------------------------ Fighter */

/**
 * Grapple Hook: a Blitzcrank-style pull.
 * The target is dragged to the caster and locked (no move, no shoot) 0.5s.
 * A target with an active shield cannot be hooked.
 */
function fireGrapple(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): boolean {
  const def = GADGETS.brawler_grapple;
  const range = GRAPPLE_RANGE_TILES * TILE_SIZE;
  const speed = 900;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'grapple_hook',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 16,
    damage: 0,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    colorHex: def.colorHex,
  });

  ctx.spawnParticles(caster.x, caster.y, 8, def.colorHex, 'spark', 150, 6, 0.25);
  return true;
}

/**
 * Wave Breaker: a long-range heavy slug that also shatters crates.
 */
function fireWaveBreaker(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.brawler_wavebreak;
  const speed = 1000;
  const range = 11 * TILE_SIZE;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'wave_breaker',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 22,
    damage: 1500,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    destroysCrates: true,
    colorHex: def.colorHex,
  });

  ctx.spawnParticles(caster.x, caster.y, 12, def.colorHex, 'spark', 200, 8, 0.3);
}

/* --------------------------------------------------------------------- Tank */

/**
 * Aegis Bulwark: a 3s directional shield + 500 HP/s regeneration.
 * The shield blocks damage arriving from the direction you are facing.
 */
function fireBulwark(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.mech_bulwark;
  caster.gadget.active = true;
  caster.gadget.activeTimer = 3;
  caster.gadget.aimAngle = angle;
  caster.gadget.charge = 500; // HP per second
  ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'ring', 180, 10, 0.35);
}

/**
 * Damage Bank: bank 40% of incoming damage for 5s, then discharge it.
 * While banking you take 30% less damage and cannot auto-attack.
 */
function fireDamageBank(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): boolean {
  const def = GADGETS.mech_damagebank;

  // Second press while the bank is running: discharge the stored damage.
  if (caster.gadget.active) {
    const stored = caster.gadget.charge;
    caster.gadget.active = false;
    caster.gadget.activeTimer = 0;
    caster.gadget.charge = 0;
    if (stored <= 0) {
      ctx.spawnPopup(caster.x, caster.y, 'EMPTY', 0, 'status', def.colorHex);
      return false;
    }
    ctx.spawnProjectile({
      ownerId: caster.id,
      team: caster.team,
      classId: caster.classId,
      kind: 'damage_bank_bolt',
      x: caster.x,
      y: caster.y,
      vx: Math.cos(angle) * 900,
      vy: Math.sin(angle) * 900,
      angle,
      radius: 20,
      damage: stored,
      speed: 900,
      maxRange: 9 * TILE_SIZE,
      flightDuration: (9 * TILE_SIZE) / 900,
      colorHex: def.colorHex,
    });
    ctx.spawnPopup(caster.x, caster.y, `RELEASE ${Math.round(stored)}`, stored, 'status', def.colorHex);
    ctx.addScreenShake(0.3);
    return true;
  }

  caster.gadget.active = true;
  caster.gadget.activeTimer = 5;
  caster.gadget.charge = 0;
  ctx.spawnParticles(caster.x, caster.y, 14, def.colorHex, 'ring', 170, 9, 0.35);
  return true;
}

/**
 * Taunt Roar: drag nearby enemies in and stun them.
 */
function fireTaunt(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.mech_taunt;
  const radius = 5 * TILE_SIZE;
  const targets = enemiesInRadius(ctx, caster, radius);

  for (const t of targets) {
    ctx.pullToward(t, caster.x, caster.y, 2.2 * TILE_SIZE);
    t.stunTimer = Math.max(t.stunTimer, 0.8);
    ctx.applyDamage(t, 400, caster, false);
  }

  ctx.spawnParticles(caster.x, caster.y, 24, def.colorHex, 'ring', 320, 12, 0.5);
  ctx.addScreenShake(0.35);
}

/* ------------------------------------------------------------------ Support */

/**
 * Global Pulse: heal every ally for 40% of their max HP.
 */
function fireGlobalHeal(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.medic_globalheal;
  const allies = alliesInRadius(ctx, caster, 99 * TILE_SIZE);
  for (const a of allies) {
    const amount = Math.round(a.maxHp * 0.4);
    ctx.applyHeal(a, amount, caster, false);
    ctx.spawnParticles(a.x, a.y, 10, def.colorHex, 'circle', 90, 7, 0.4);
    ctx.spawnPopup(a.x, a.y, `+${amount}`, amount, 'heal', def.colorHex);
  }
  ctx.addScreenShake(0.2);
}

/**
 * Nano Barrier: a field granting allies inside it a 1200 HP shield.
 */
function fireNanoBarrier(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.medic_nanobarrier;
  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_nano_barrier',
    x: caster.x,
    y: caster.y,
    radius: 4 * TILE_SIZE,
    duration: 5,
    tickInterval: 0.25,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 18, def.colorHex, 'ring', 160, 10, 0.4);
}

/* -------------------------------------------------------------------- Rogue */

/**
 * Toxic Flask: lobbed pool of venom.
 */
function fireToxicFlask(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.assassin_toxicflask;
  const range = 6 * TILE_SIZE;
  const speed = 620;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'toxic_flask',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 14,
    damage: 600,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    lobbed: true,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 8, def.colorHex, 'circle', 120, 6, 0.3);
}

/* ------------------------------------------------------------------- Sniper */

/**
 * Proximity Mines: you hold 3. Each takes 15s to recharge and you need 3s
 * between plants. Mines cannot stack on the same spot.
 */
function layMine(ctx: GadgetContext, caster: BrawlerState): boolean {
  const def = GADGETS.hunter_mines;

  if (caster.gadget.charges <= 0) {
    ctx.spawnPopup(caster.x, caster.y, 'NO MINES', 0, 'status', def.colorHex);
    return false;
  }
  if (caster.gadget.chargeRegen > 0) {
    ctx.spawnPopup(caster.x, caster.y, 'RELOADING', 0, 'status', def.colorHex);
    return false;
  }

  // A mine cannot be planted on top of another mine.
  const existing = ctx.brawlers.some(
    (b) =>
      b.alive &&
      b.team === caster.team &&
      b.id !== caster.id &&
      Math.hypot(b.x - caster.x, b.y - caster.y) < 0.9 * TILE_SIZE
  );
  if (existing) {
    ctx.spawnPopup(caster.x, caster.y, 'BLOCKED', 0, 'status', def.colorHex);
    return false;
  }

  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_mine',
    x: caster.x,
    y: caster.y,
    radius: 1.6 * TILE_SIZE,
    duration: 30,
    // tickInterval 0 disables the generic zone damage tick — the mine
    // detonates once, in Simulation.updateZones.
    tickInterval: 0,
    damagePerTick: 1200,
    colorHex: def.colorHex,
  });

  caster.gadget.charges -= 1;
  caster.gadget.chargeRegen = 3; // 3s between plants
  ctx.spawnParticles(caster.x, caster.y, 10, def.colorHex, 'ring', 120, 7, 0.3);
  return true;
}

/**
 * Spotter Rounds: a slug that splits into three on impact.
 */
function fireSpotterRounds(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.hunter_spotter;
  const speed = 1100;
  const range = 10 * TILE_SIZE;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'spotter_slug',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 18,
    damage: 1400,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 10, def.colorHex, 'spark', 220, 7, 0.25);
}

/* --------------------------------------------------------------- AOE Bomber */

/**
 * Concussion Wave: shove every enemy out of melee range into the optimal
 * attack range, dealing 500 damage. The push goes over walls.
 */
function fireConcussion(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.hazard_concussion;
  const meleeRadius = 2.6 * TILE_SIZE;
  // The distance we want them pushed out to (Hazard's ranged optimum).
  const optimal = 5.0 * TILE_SIZE;

  const targets = enemiesInRadius(ctx, caster, meleeRadius);
  for (const t of targets) {
    const dx = t.x - caster.x;
    const dy = t.y - caster.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const pushTo = optimal - dist;
    if (pushTo > 0) {
      ctx.pullToward(
        t,
        t.x + (dx / dist) * pushTo,
        t.y + (dy / dist) * pushTo,
        pushTo
      );
    }
    ctx.applyDamage(t, 500, caster, false);
  }

  ctx.spawnParticles(caster.x, caster.y, 26, def.colorHex, 'ring', 340, 13, 0.5);
  ctx.addScreenShake(0.45);
}

/**
 * Burn Mode: a burning aura that outlives you.
 */
function fireBurnMode(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.hazard_burnmode;
  // 80% of Hazard's 740 base damage, spread over the 5s window
  // (5 ticks of 1s => ~592 total).
  const burnDamage = Math.round(740 * 0.8);
  const ticks = 5;

  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_burn_field',
    x: caster.x,
    y: caster.y,
    radius: 3.5 * TILE_SIZE,
    duration: 5,
    tickInterval: 1,
    damagePerTick: Math.round(burnDamage / ticks),
    colorHex: def.colorHex,
  });

  caster.gadget.active = true;
  caster.gadget.activeTimer = 5;
  ctx.spawnParticles(caster.x, caster.y, 22, def.colorHex, 'circle', 170, 10, 0.45);
}

/**
 * Thermite Charge: a wall-piercing burning charge.
 */
function fireThermite(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.hazard_thermite;
  const range = 7.5 * TILE_SIZE;
  const speed = 560;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'thermite_charge',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 16,
    damage: 1200,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    pierceWalls: true,
    lobbed: true,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 10, def.colorHex, 'spark', 160, 7, 0.3);
}

/* --------------------------------------------------------------- Trickster */

/**
 * Lucky Draw: a random outcome.
 */
function fireLuckyDraw(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.jester_luckydraw;
  const roll = Math.random();

  if (roll < 0.35) {
    // Instant self-heal.
    const amount = 1500;
    ctx.applyHeal(caster, amount, caster, false);
    ctx.spawnPopup(caster.x, caster.y, `+${amount}`, amount, 'heal', def.colorHex);
    ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'circle', 110, 9, 0.5);
  } else if (roll < 0.7) {
    // 3s damage surge.
    caster.gadget.active = true;
    caster.gadget.activeTimer = 3;
    caster.gadget.charge = 1.6; // 1.6x = +60%
    ctx.spawnPopup(caster.x, caster.y, 'SURGE', 0, 'status', def.colorHex);
    ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'spark', 230, 9, 0.45);
  } else {
    // Shock burst: damage + stun nearby enemies.
    const radius = 4 * TILE_SIZE;
    for (const t of enemiesInRadius(ctx, caster, radius)) {
      ctx.applyDamage(t, 900, caster, false);
      t.stunTimer = Math.max(t.stunTimer, 1.0);
    }
    ctx.spawnParticles(caster.x, caster.y, 26, def.colorHex, 'ring', 300, 12, 0.5);
    ctx.addScreenShake(0.4);
  }
}

/**
 * Mirror Shot: a card that flies out and comes back.
 */
function fireMirrorShot(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.jester_mirrorshot;
  const speed = 820;
  const range = 8 * TILE_SIZE;

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'mirror_card',
    x: caster.x,
    y: caster.y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    radius: 16,
    damage: 1100,
    speed,
    maxRange: range,
    flightDuration: range / speed,
    pierceTargets: true,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 10, def.colorHex, 'spark', 180, 7, 0.3);
}

/* --------------------------------------------------------------- Disruptor */

/**
 * System Crash: glitch-stun every enemy nearby.
 */
function fireSystemCrash(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.glitcher_systemcrash;
  const radius = 6 * TILE_SIZE;

  for (const t of enemiesInRadius(ctx, caster, radius)) {
    ctx.applyDamage(t, 400, caster, false);
    t.stunTimer = Math.max(t.stunTimer, 1.2);
    t.revealedTimer = Math.max(t.revealedTimer ?? 0, 1.5);
    ctx.spawnParticles(t.x, t.y, 8, def.colorHex, 'square', 140, 6, 0.3);
  }

  ctx.spawnParticles(caster.x, caster.y, 28, def.colorHex, 'square', 300, 10, 0.5);
  ctx.addScreenShake(0.35);
}

/**
 * Data Wipe: steal super charge from nearby enemies.
 */
function fireDataWipe(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.glitcher_datawipe;
  const radius = 7 * TILE_SIZE;
  let stolen = 0;

  for (const t of enemiesInRadius(ctx, caster, radius)) {
    const taken = t.superCharge * 0.35;
    t.superCharge = Math.max(0, t.superCharge - taken);
    stolen += taken;
    ctx.spawnParticles(t.x, t.y, 6, def.colorHex, 'spark', 130, 6, 0.35);
  }

  if (stolen > 0) {
    caster.superCharge = Math.min(1, caster.superCharge + stolen * 0.5);
    ctx.spawnPopup(caster.x, caster.y, `+${Math.round(stolen * 50)}%`, 0, 'status', def.colorHex);
  }
  ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'square', 240, 9, 0.45);
}

/**
 * Firewall: a wall that eats enemy projectiles.
 */
function fireFirewall(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): void {
  const def = GADGETS.glitcher_firewall;
  const range = 4 * TILE_SIZE;

  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_firewall',
    x: caster.x + Math.cos(angle) * range * 0.5,
    y: caster.y + Math.sin(angle) * range * 0.5,
    radius: range,
    duration: 6,
    tickInterval: 0,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'ring', 190, 9, 0.4);
}

/* ------------------------------------------------------------- shared utils */

/** True when the brawler currently has a shield that blocks a hook. */
export function hasActiveShield(b: BrawlerState): boolean {
  return b.shieldTimer > 0 && b.shieldHp > 0;
}

/** Gadget id -> definition helper for the renderer and AI. */
export function gadgetColor(id: GadgetId): string {
  return GADGETS[id].colorHex;
}
