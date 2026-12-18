import { GADGETS } from '../data/gadgets';
import { TILE_SIZE, WORLD_HEIGHT, WORLD_WIDTH } from '../data/maps';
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
  readonly zones: readonly ZoneState[];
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

const _scratchTargets: BrawlerState[] = [];

function clampWorld(x: number, y: number, pad = 24): { x: number; y: number } {
  const sx = Number.isFinite(x) ? x : WORLD_WIDTH * 0.5;
  const sy = Number.isFinite(y) ? y : WORLD_HEIGHT * 0.5;
  return {
    x: Math.max(pad, Math.min(WORLD_WIDTH - pad, sx)),
    y: Math.max(pad, Math.min(WORLD_HEIGHT - pad, sy)),
  };
}

function enemiesInRadius(
  ctx: GadgetContext,
  source: BrawlerState,
  radiusPx: number
): BrawlerState[] {
  _scratchTargets.length = 0;
  const candidates = ctx.spatialGrid.queryRadius(source.x, source.y, radiusPx);
  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i];
    if (!t.alive || t.team === source.team || t.jumpAirTimer > 0) continue;
    _scratchTargets.push(t);
  }
  return _scratchTargets;
}

/**
 * Fires the equipped gadget.
 * Returns true when the gadget actually fired (false when still on cooldown).
 */
export function executeGadget(
  ctx: GadgetContext,
  caster: BrawlerState,
  input: InputState,
  rawAngle: number
): boolean {
  const g = caster.gadget;
  const angle = Number.isFinite(rawAngle) ? rawAngle : caster.aimAngle;
  const isBankDischarge =
    caster.gadgetId === 'mech_damagebank' && g.active && g.cooldown <= 0;

  if (!isBankDischarge && g.cooldown > 0) return false;

  const def = GADGETS[caster.gadgetId];
  g.aimAngle = angle;

  let fired = true;
  let customCooldown: number | null = null;
  switch (caster.gadgetId) {
    case 'brawler_grapple':
      fired = fireGrapple(ctx, caster, angle);
      break;
    case 'brawler_wavebreak':
      fireWaveBreaker(ctx, caster, angle);
      break;
    case 'brawler_adrenaline':
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 4);
      caster.shieldTimer = Math.max(caster.shieldTimer, 4);
      caster.shieldHp = Math.max(caster.shieldHp, 1050);
      g.active = true;
      g.activeTimer = 4;
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'ring', 220, 9, 0.35);
      break;

    case 'mech_bulwark':
      fireBulwark(ctx, caster, angle);
      break;
    case 'mech_damagebank': {
      const bankRes = fireDamageBank(ctx, caster, angle);
      fired = bankRes.fired;
      customCooldown = bankRes.cooldown;
      break;
    }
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
      caster.shieldTimer = Math.max(caster.shieldTimer, 3.5);
      caster.shieldHp = Math.max(caster.shieldHp, 1250);
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.5);
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'spark', 240, 7, 0.35);
      break;
    case 'assassin_poisonfrenzy':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 5;
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.0);
      ctx.spawnParticles(caster.x, caster.y, 16, def.colorHex, 'circle', 180, 7, 0.4);
      break;
    case 'assassin_toxicflask':
      fireToxicFlask(ctx, caster, input, angle);
      break;

    case 'hunter_mines':
      fired = layMine(ctx, caster);
      break;
    case 'hunter_scope':
      caster.gadget.active = true;
      caster.gadget.activeTimer = 3.5;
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
      fireThermite(ctx, caster, input, angle);
      break;

    case 'jester_luckydraw':
      fireLuckyDraw(ctx, caster);
      break;
    case 'jester_mirrorshot':
      fireMirrorShot(ctx, caster, angle);
      break;
    case 'jester_twinchaos':
      caster.gadget.charges = 4;
      caster.gadget.active = true;
      caster.gadget.activeTimer = 10;
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.0);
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
    g.cooldown = customCooldown !== null ? customCooldown : def.cooldownSec;
    ctx.emitEvent({
      type: 'gadget',
      x: caster.x,
      y: caster.y,
      classId: caster.classId,
      team: caster.team,
      value: 0,
      brawlerId: caster.id,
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
  const speed = 1050;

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
    radius: 18,
    damage: 240,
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
    damage: 1120,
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
 * Damage Bank: bank 40% of incoming damage for 5s, then discharge it on 2nd press.
 * Press 1 starts banking with a brief 0.25s debounce; Press 2 fires the stored bolt
 * and starts the full 10s cooldown.
 */
function fireDamageBank(
  ctx: GadgetContext,
  caster: BrawlerState,
  angle: number
): { fired: boolean; cooldown: number | null } {
  const def = GADGETS.mech_damagebank;

  // Second press while the bank is running: discharge the stored damage.
  if (caster.gadget.active) {
    const stored = Math.round(caster.gadget.charge);
    caster.gadget.active = false;
    caster.gadget.activeTimer = 0;
    caster.gadget.charge = 0;
    const boltDamage = Math.max(500, Math.min(3500, stored));
    ctx.spawnProjectile({
      ownerId: caster.id,
      team: caster.team,
      classId: caster.classId,
      kind: 'damage_bank_bolt',
      x: caster.x + Math.cos(angle) * 20,
      y: caster.y + Math.sin(angle) * 20,
      vx: Math.cos(angle) * 900,
      vy: Math.sin(angle) * 900,
      angle,
      radius: 22,
      damage: boltDamage,
      speed: 900,
      maxRange: 9 * TILE_SIZE,
      flightDuration: (9 * TILE_SIZE) / 900,
      colorHex: def.colorHex,
    });
    ctx.spawnPopup(
      caster.x,
      caster.y,
      stored > 0 ? `RELEASE ${boltDamage}` : 'PULSE 500',
      boltDamage,
      'status',
      def.colorHex
    );
    ctx.addScreenShake(stored > 800 ? 0.35 : 0.2);
    return { fired: true, cooldown: def.cooldownSec };
  }

  caster.gadget.active = true;
  caster.gadget.activeTimer = 4;
  caster.gadget.charge = 0;
  ctx.spawnPopup(caster.x, caster.y - 26, 'BANKING', 0, 'status', def.colorHex);
  ctx.spawnParticles(caster.x, caster.y, 14, def.colorHex, 'ring', 170, 9, 0.35);
  // Short 0.25s debounce so accidental double-clicks don't immediately release 0 charge,
  // while deliberate 2nd press works anytime during the 5s banking window.
  return { fired: true, cooldown: 0.25 };
}

/**
 * Taunt Roar: drag nearby enemies in and stun them.
 */
function fireTaunt(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.mech_taunt;
  const radius = 5 * TILE_SIZE;
  const targets = enemiesInRadius(ctx, caster, radius);

  for (const t of targets) {
    ctx.pullToward(t, caster.x, caster.y, 2.0 * TILE_SIZE);
    t.stunTimer = Math.max(t.stunTimer, 0.65);
    ctx.applyDamage(t, 260, caster, false);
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
  for (let i = 0; i < ctx.brawlers.length; i++) {
    const a = ctx.brawlers[i];
    if (!a.alive || a.team !== caster.team) continue;
    const amount = Math.round(a.maxHp * 0.27);
    ctx.applyHeal(a, amount, caster, false);
    ctx.spawnParticles(a.x, a.y, 10, def.colorHex, 'circle', 90, 7, 0.4);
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
  input: InputState,
  angle: number
): void {
  const def = GADGETS.assassin_toxicflask;
  const maxRange = 6 * TILE_SIZE;
  const speed = 620;
  const rawAimMag = Math.hypot(
    Number.isFinite(input.aimX) ? input.aimX : 0,
    Number.isFinite(input.aimY) ? input.aimY : 0
  );
  const desiredDist =
    rawAimMag > 1.5
      ? Math.max(TILE_SIZE, Math.min(maxRange, rawAimMag))
      : maxRange * 0.85;
  const dest = clampWorld(
    caster.x + Math.cos(angle) * desiredDist,
    caster.y + Math.sin(angle) * desiredDist,
    24
  );
  const actualDist = Math.hypot(dest.x - caster.x, dest.y - caster.y);
  const flightDuration = Math.max(0.2, actualDist / speed);

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'toxic_flask',
    x: caster.x,
    y: caster.y,
    targetX: dest.x,
    targetY: dest.y,
    vx: (dest.x - caster.x) / flightDuration,
    vy: (dest.y - caster.y) / flightDuration,
    angle,
    radius: 14,
    damage: 600,
    speed,
    maxRange,
    flightDuration,
    lobbed: true,
    pierceWalls: true,
    pierceTargets: true,
    aoeRadius: 2.5 * TILE_SIZE,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 8, def.colorHex, 'circle', 120, 6, 0.3);
}

/* ------------------------------------------------------------------- Sniper */

/**
 * Proximity Mines: you hold 3. Each takes 15s to recharge (tracked in chargeRegen)
 * and you need 3s between plants (tracked in cooldown). Mines cannot stack on the same spot.
 */
function layMine(ctx: GadgetContext, caster: BrawlerState): boolean {
  const def = GADGETS.hunter_mines;

  if (caster.gadget.charges <= 0) {
    ctx.spawnPopup(caster.x, caster.y, 'NO MINES', 0, 'status', def.colorHex);
    return false;
  }

  // A mine cannot be planted on top of another active mine from the same team.
  const minDistSq = (0.9 * TILE_SIZE) * (0.9 * TILE_SIZE);
  for (let i = 0; i < ctx.zones.length; i++) {
    const z = ctx.zones[i];
    if (z.type !== 'gadget_mine' || z.triggered || z.team !== caster.team) continue;
    const dx = z.x - caster.x;
    const dy = z.y - caster.y;
    if (dx * dx + dy * dy < minDistSq) {
      ctx.spawnPopup(caster.x, caster.y, 'TOO CLOSE', 0, 'status', def.colorHex);
      return false;
    }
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
    damagePerTick: 720,
    colorHex: def.colorHex,
  });

  caster.gadget.charges -= 1;
  if (caster.gadget.chargeRegen <= 0) {
    caster.gadget.chargeRegen = 15; // 15s per mine recharge
  }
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
    damage: 840,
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
  caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.0);

  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_burn_field',
    x: caster.x,
    y: caster.y,
    radius: 3.5 * TILE_SIZE,
    duration: 5,
    tickInterval: 0.75,
    damagePerTick: 165,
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
  input: InputState,
  angle: number
): void {
  const def = GADGETS.hazard_thermite;
  const maxRange = 7.5 * TILE_SIZE;
  const speed = 560;
  const rawAimMag = Math.hypot(
    Number.isFinite(input.aimX) ? input.aimX : 0,
    Number.isFinite(input.aimY) ? input.aimY : 0
  );
  const desiredDist =
    rawAimMag > 1.5
      ? Math.max(TILE_SIZE, Math.min(maxRange, rawAimMag))
      : maxRange * 0.85;
  const dest = clampWorld(
    caster.x + Math.cos(angle) * desiredDist,
    caster.y + Math.sin(angle) * desiredDist,
    24
  );
  const actualDist = Math.hypot(dest.x - caster.x, dest.y - caster.y);
  const flightDuration = Math.max(0.22, actualDist / speed);

  ctx.spawnProjectile({
    ownerId: caster.id,
    team: caster.team,
    classId: caster.classId,
    kind: 'thermite_charge',
    x: caster.x,
    y: caster.y,
    targetX: dest.x,
    targetY: dest.y,
    vx: (dest.x - caster.x) / flightDuration,
    vy: (dest.y - caster.y) / flightDuration,
    angle,
    radius: 16,
    damage: 780,
    speed,
    maxRange,
    flightDuration,
    pierceWalls: true,
    pierceTargets: true,
    lobbed: true,
    aoeRadius: 3.0 * TILE_SIZE,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(caster.x, caster.y, 10, def.colorHex, 'spark', 160, 7, 0.3);
}

/* --------------------------------------------------------------- Trickster */

/**
 * Lucky Draw: fair chaos roll (avoids wasting self-heal when already near full HP,
 * and avoids rolling the exact same outcome twice in a row via gadget.charge2).
 */
function fireLuckyDraw(ctx: GadgetContext, caster: BrawlerState): void {
  const def = GADGETS.jester_luckydraw;
  const lastOutcome = caster.gadget.charge2; // 1=heal, 2=surge, 3=shock
  const hpRatio = caster.hp / Math.max(1, caster.maxHp);

  const weights: Array<{ id: number; w: number }> = [
    { id: 1, w: hpRatio > 0.9 ? 0.05 : lastOutcome === 1 ? 0.15 : 0.35 },
    { id: 2, w: lastOutcome === 2 ? 0.15 : 0.35 },
    { id: 3, w: lastOutcome === 3 ? 0.15 : 0.3 },
  ];
  const totalW = weights[0].w + weights[1].w + weights[2].w;
  let roll = Math.random() * totalW;
  let pick = 2;
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i].w;
    if (roll <= 0) {
      pick = weights[i].id;
      break;
    }
  }
  caster.gadget.charge2 = pick;

  if (pick === 1) {
    // Instant self-heal.
    const amount = 1500;
    ctx.applyHeal(caster, amount, caster, false);
    ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'circle', 110, 9, 0.5);
  } else if (pick === 2) {
    // 3s damage surge.
    caster.gadget.active = true;
    caster.gadget.activeTimer = 3;
    caster.gadget.charge = 1.6; // 1.6x = +60%
    ctx.spawnPopup(caster.x, caster.y, 'SURGE +60%', 0, 'status', def.colorHex);
    ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'spark', 230, 9, 0.45);
  } else {
    // Shock burst: damage + stun nearby enemies.
    const radius = 4 * TILE_SIZE;
    const targets = enemiesInRadius(ctx, caster, radius);
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      ctx.applyDamage(t, 900, caster, false);
      if (t.alive && t.spawnShieldTimer <= 0) {
        t.stunTimer = Math.max(t.stunTimer, 1.0);
      }
    }
    ctx.spawnPopup(caster.x, caster.y, 'SHOCK BURST', 0, 'status', def.colorHex);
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
    damage: 780,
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
    ctx.applyDamage(t, 560, caster, false);
    t.stunTimer = Math.max(t.stunTimer, 1.4);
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
    ctx.applyDamage(t, 450, caster, false);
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
  const offset = 2.0 * TILE_SIZE;
  const dest = clampWorld(
    caster.x + Math.cos(angle) * offset,
    caster.y + Math.sin(angle) * offset,
    TILE_SIZE
  );

  ctx.spawnZone({
    ownerId: caster.id,
    team: caster.team,
    type: 'gadget_firewall',
    x: dest.x,
    y: dest.y,
    radius: 2.3 * TILE_SIZE,
    duration: 6,
    tickInterval: 0.6,
    damagePerTick: 130,
    slowFactor: 0.25,
    colorHex: def.colorHex,
  });
  ctx.spawnParticles(dest.x, dest.y, 16, def.colorHex, 'ring', 190, 9, 0.4);
}

/* ------------------------------------------------------------- shared utils */

/** True when the brawler currently has a shield that blocks a hook. */
export function hasActiveShield(b: BrawlerState): boolean {
  return (
    (b.shieldTimer > 0 && b.shieldHp > 0) ||
    (b.gadgetId === 'mech_bulwark' && b.gadget.active)
  );
}

/** Gadget id -> definition helper for the renderer and AI. */
export function gadgetColor(id: GadgetId): string {
  return GADGETS[id].colorHex;
}
