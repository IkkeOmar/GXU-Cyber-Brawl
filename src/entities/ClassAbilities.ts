import { CLASSES } from '../data/classes';
import { TILE_SIZE, WORLD_HEIGHT, WORLD_WIDTH } from '../data/maps';
import type { MapEngine } from '../core/MapEngine';
import type { SpatialGrid } from '../core/SpatialGrid';
import type {
  BrawlerState,
  ClassId,
  InputState,
  JesterBoxOutcome,
  JesterMode,
  ParticleShape,
  PopupKind,
  ProjectileKind,
  ProjectileState,
  SimulationEvent,
  ZoneState,
  ZoneType,
} from '../types';

export interface AbilityContext {
  readonly map: MapEngine;
  readonly spatialGrid: SpatialGrid;
  readonly brawlers: BrawlerState[];
  readonly isHordeMode?: boolean;
  spawnProjectile(init: Partial<ProjectileState> & {
    ownerId: string;
    team: BrawlerState['team'];
    classId: ClassId;
    kind: ProjectileKind;
    x: number;
    y: number;
    angle: number;
    colorHex: string;
  }, isSuper?: boolean, barrageGroupId?: string): ProjectileState;
  spawnZone(init: Partial<ZoneState> & {
    ownerId: string;
    team: BrawlerState['team'];
    type: ZoneType;
    x: number;
    y: number;
    radius: number;
    duration: number;
    colorHex: string;
  }, barrageGroupId?: string): ZoneState;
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
  destroyCratesInRadius(x: number, y: number, radiusPx: number): void;
  damageCratesInCone(
    x: number,
    y: number,
    angle: number,
    rangePx: number,
    halfConeRad: number,
    damage: number
  ): void;
  emitEvent(event: SimulationEvent): void;
  addScreenShake(amount: number): void;
  triggerHitStop(durationSec: number): void;
  nextGroupId(): string;
}

const JESTER_MODES: readonly JesterMode[] = ['shotgun', 'gun', 'slash'];

/**
 * Picks Jester's next weapon mode fairly: avoids repeating the exact same mode
 * back-to-back so the player always experiences fresh weapon cycling without RNG droughts.
 */
export function pickRandomJesterMode(exclude?: JesterMode): JesterMode {
  if (!exclude) {
    return JESTER_MODES[Math.floor(Math.random() * JESTER_MODES.length)];
  }
  const idx = JESTER_MODES.indexOf(exclude);
  const offset = 1 + Math.floor(Math.random() * (JESTER_MODES.length - 1));
  return JESTER_MODES[(idx + offset) % JESTER_MODES.length];
}

const JESTER_OUTCOMES: readonly JesterBoxOutcome[] = [
  'smoke_invis',
  'stun_pulse',
  'speed_heal',
  'plasma_blast',
];

function pickFairJesterOutcome(prev: JesterBoxOutcome | null, casterHpRatio: number): JesterBoxOutcome {
  // Avoid repeating the previous outcome back-to-back, and avoid wasting speed_heal when near full HP.
  let count = 0;
  const candidates: JesterBoxOutcome[] = [];
  for (let i = 0; i < JESTER_OUTCOMES.length; i++) {
    const o = JESTER_OUTCOMES[i];
    if (o === prev) continue;
    if (o === 'speed_heal' && casterHpRatio > 0.88) continue;
    candidates[count++] = o;
  }
  if (count === 0) {
    return JESTER_OUTCOMES[Math.floor(Math.random() * JESTER_OUTCOMES.length)];
  }
  return candidates[Math.floor(Math.random() * count)];
}

const JESTER_TELEGRAPHS: Record<JesterBoxOutcome, string> = {
  smoke_invis: 'SMOKE',
  stun_pulse: 'STUN',
  speed_heal: 'BOOST',
  plasma_blast: 'BLAST',
};

function clampWorld(x: number, y: number, pad = 24): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? x : WORLD_WIDTH * 0.5;
  const safeY = Number.isFinite(y) ? y : WORLD_HEIGHT * 0.5;
  return {
    x: Math.max(pad, Math.min(WORLD_WIDTH - pad, safeX)),
    y: Math.max(pad, Math.min(WORLD_HEIGHT - pad, safeY)),
  };
}

function safeAngle(angle: number, fallback = 0): number {
  return Number.isFinite(angle) ? angle : Number.isFinite(fallback) ? fallback : 0;
}

function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return Math.abs(diff);
}

/**
 * Resolves a target world point along `angle` using InputState's aim delta when available,
 * or a sensible default fraction of `maxRangePx`.
 */
function resolveAimTarget(
  caster: BrawlerState,
  input: InputState,
  angle: number,
  minRangePx: number,
  maxRangePx: number,
  defaultFraction = 0.8
): { x: number; y: number; dist: number } {
  const safeAimX = Number.isFinite(input.aimX) ? input.aimX : 0;
  const safeAimY = Number.isFinite(input.aimY) ? input.aimY : 0;
  const aimMag = Math.hypot(safeAimX, safeAimY);
  let rawDist: number;
  if (input.autoAim && aimMag <= 1.5) {
    rawDist = maxRangePx * defaultFraction;
  } else if (aimMag > 1.5) {
    rawDist = aimMag;
  } else if (aimMag > 0.05) {
    rawDist = maxRangePx * Math.min(1, aimMag);
  } else {
    rawDist = maxRangePx * defaultFraction;
  }

  const dist = Math.max(minRangePx, Math.min(maxRangePx, rawDist));
  const a = safeAngle(angle, caster.aimAngle);
  const clamped = clampWorld(
    caster.x + Math.cos(a) * dist,
    caster.y + Math.sin(a) * dist,
    20
  );
  return {
    x: clamped.x,
    y: clamped.y,
    dist: Math.hypot(clamped.x - caster.x, clamped.y - caster.y),
  };
}

/**
 * Executes a class's primary Auto-Attack at Level 1.
 */
export function executeAutoAttack(
  ctx: AbilityContext,
  caster: BrawlerState,
  input: InputState,
  rawAngle: number,
  ammoBefore = Math.floor(caster.ammo)
): void {
  const angle = safeAngle(rawAngle, caster.aimAngle);
  const def = CLASSES[caster.classId];
  const rangePx = def.rangeTiles * TILE_SIZE;
  caster.attackAnimTimer = Math.max(
    0.24,
    Math.min(0.45, def.attackCooldownSec * 0.85)
  );
  caster.attackAnimAngle = angle;
  caster.revealedTimer = Math.max(caster.revealedTimer ?? 0, 1.0);
  caster.aimAngle = angle;

  switch (caster.classId) {
    case 'brawler': {
      // Wide melee cone combo (+20% reach in Horde PvE via Siphon Fists Cyber-Mod)
      const coneRange = ctx.isHordeMode ? rangePx * 1.2 : rangePx;
      const coneHalfRad = ((def.coneAngleDeg ?? 85) * Math.PI) / 360;
      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'melee_cone',
        x: caster.x,
        y: caster.y,
        angle,
        damage: def.baseDmg,
        maxRange: coneRange,
        aoeRadius: coneRange,
        flightDuration: 0.16,
        pierceTargets: true,
        colorHex: def.colorHex,
      });

      const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, coneRange);
      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
        const dx = target.x - caster.x;
        const dy = target.y - caster.y;
        const dist = Math.hypot(dx, dy);
        if (dist > coneRange + (target.radius ?? 19.2)) continue;
        const angleToTarget = Math.atan2(dy, dx);
        if (dist > 16 && normalizeAngleDiff(angleToTarget, angle) > coneHalfRad) {
          continue;
        }
        if (!ctx.map.hasLineOfSight(caster.x, caster.y, target.x, target.y)) {
          continue;
        }
        ctx.applyDamage(target, def.baseDmg, caster, false);
      }

      ctx.damageCratesInCone(
        caster.x,
        caster.y,
        angle,
        coneRange,
        coneHalfRad,
        def.baseDmg
      );

      ctx.spawnParticles(
        caster.x + Math.cos(angle) * 32,
        caster.y + Math.sin(angle) * 32,
        7,
        def.accentHex,
        'spark',
        180,
        6,
        0.22
      );
      ctx.emitEvent({
        type: 'melee',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'mech': {
      // Heavy frontal cleave arc (1400 dmg, 2.5t, 110 deg)
      const coneHalfRad = ((def.coneAngleDeg ?? 110) * Math.PI) / 360;
      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'cleave_arc',
        x: caster.x,
        y: caster.y,
        angle,
        damage: def.baseDmg,
        maxRange: rangePx,
        aoeRadius: rangePx,
        flightDuration: 0.18,
        pierceTargets: true,
        colorHex: def.colorHex,
      });

      const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, rangePx);
      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
        const dx = target.x - caster.x;
        const dy = target.y - caster.y;
        const dist = Math.hypot(dx, dy);
        if (dist > rangePx + (target.radius ?? 19.2)) continue;
        const angleToTarget = Math.atan2(dy, dx);
        if (dist > 16 && normalizeAngleDiff(angleToTarget, angle) > coneHalfRad) {
          continue;
        }
        if (!ctx.map.hasLineOfSight(caster.x, caster.y, target.x, target.y)) {
          continue;
        }
        ctx.applyDamage(target, def.baseDmg, caster, false);
      }

      ctx.damageCratesInCone(
        caster.x,
        caster.y,
        angle,
        rangePx,
        coneHalfRad,
        def.baseDmg
      );

      ctx.spawnParticles(
        caster.x + Math.cos(angle) * 28,
        caster.y + Math.sin(angle) * 28,
        8,
        def.accentHex,
        'spark',
        200,
        7,
        0.24
      );
      ctx.emitEvent({
        type: 'melee',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'medic': {
      // Straight energy bolt (900 dmg to foes / 900 heal to allies, 7.0t)
      const speed = def.projectileSpeed ?? 640;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'medic_bolt',
        x: caster.x + cos * 20,
        y: caster.y + sin * 20,
        vx: cos * speed,
        vy: sin * speed,
        angle,
        radius: 10,
        damage: def.baseDmg,
        healAmount: def.healPerShot ?? def.baseDmg,
        speed,
        maxRange: rangePx,
        colorHex: def.colorHex,
      });
      ctx.emitEvent({
        type: 'laser',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'assassin': {
      // Shadow Combo: 1st (ammoBefore === maxAmmo) & last (ammoBefore <= 1) shot dash (720 dmg);
      // middle shots (3 or 2) unleash a wide 100-deg dual-dagger melee slash (820 dmg).
      // Gadgets override the mix: Dash Frenzy = always dash, Venom Frenzy = always slash.
      const dashFrenzy =
        caster.gadgetId === 'assassin_dashfrenzy' && caster.gadget.active;
      const poisonFrenzy =
        caster.gadgetId === 'assassin_poisonfrenzy' && caster.gadget.active;
      const isDashShot = dashFrenzy
        ? true
        : poisonFrenzy
          ? false
          : ammoBefore >= caster.maxAmmo || ammoBefore <= 1;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      if (isDashShot) {
        const speed = def.projectileSpeed ?? 500;
        const dashRange = 3.1 * TILE_SIZE;
        const dashDuration = dashRange / speed;

        caster.dashTimer = dashDuration;
        caster.dashVx = cos * speed;
        caster.dashVy = sin * speed;

        ctx.spawnProjectile({
          ownerId: caster.id,
          team: caster.team,
          classId: caster.classId,
          kind: 'dagger_dash',
          x: caster.x,
          y: caster.y,
          vx: cos * speed,
          vy: sin * speed,
          angle,
          radius: 28,
          damage: 860,
          speed,
          maxRange: dashRange,
          flightDuration: dashDuration,
          pierceTargets: true,
          colorHex: def.colorHex,
        });
      } else {
        const slashRange = 2.8 * TILE_SIZE;
        const coneHalfRad = (105 * Math.PI) / 360;
        ctx.spawnProjectile({
          ownerId: caster.id,
          team: caster.team,
          classId: caster.classId,
          kind: 'dagger_slash',
          x: caster.x,
          y: caster.y,
          angle,
          damage: 940,
          maxRange: slashRange,
          aoeRadius: slashRange,
          flightDuration: 0.18,
          pierceTargets: true,
          colorHex: def.accentHex,
        });

        const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, slashRange);
        for (let i = 0; i < nearby.length; i++) {
          const target = nearby[i];
          if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
          const dx = target.x - caster.x;
          const dy = target.y - caster.y;
          const dist = Math.hypot(dx, dy);
          if (dist > slashRange + (target.radius ?? 19.2)) continue;
          const angleToTarget = Math.atan2(dy, dx);
          if (dist > 16 && normalizeAngleDiff(angleToTarget, angle) > coneHalfRad) {
            continue;
          }
          if (!ctx.map.hasLineOfSight(caster.x, caster.y, target.x, target.y)) {
            continue;
          }
          const res = ctx.applyDamage(target, 940, caster, false);
          if (target.alive && !res.killed) {
            if (poisonFrenzy) {
              // Venom Frenzy: poison that burns 10-20% of the TARGET's max HP,
              // scaled up when the target is tankier than the assassin.
              const ratio = target.maxHp / Math.max(1, caster.maxHp);
              const pct = Math.min(0.2, Math.max(0.1, 0.1 * ratio));
              const totalBurn = target.maxHp * pct;
              // 4 ticks over 3s.
              ctx.applyPoison(target, caster, totalBurn / 4, 3.0);
            } else {
              ctx.applyPoison(target, caster, 120, 3.0);
            }
          }
        }

        ctx.damageCratesInCone(
          caster.x,
          caster.y,
          angle,
          slashRange,
          coneHalfRad,
          940
        );
      }

      ctx.spawnParticles(
        caster.x + cos * 22,
        caster.y + sin * 22,
        8,
        def.accentHex,
        'spark',
        180,
        5,
        0.22
      );
      ctx.emitEvent({
        type: 'melee',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'hunter': {
      // High-velocity thin railgun shot (pierces up to 3 zombies in Horde PvE via Hyper-Pierce Rail)
      const speed = def.projectileSpeed ?? 1120;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Cyber Scope: while scoped, shots punch through walls.
      const scoped = caster.gadgetId === 'hunter_scope' && caster.gadget.active;
      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'railgun',
        x: caster.x + cos * 22,
        y: caster.y + sin * 22,
        vx: cos * speed,
        vy: sin * speed,
        angle,
        radius: 7,
        damage: def.baseDmg,
        speed,
        maxRange: rangePx,
        pierceWalls: scoped,
        pierceTargets: Boolean(ctx.isHordeMode),
        colorHex: def.colorHex,
      });
      ctx.emitEvent({
        type: 'laser',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'hazard': {
      // Lobbed bomb over walls with ground blast ring (1200 dmg, 6.5t)
      const speed = def.projectileSpeed ?? 420;
      const target = resolveAimTarget(caster, input, angle, 48, rangePx, 0.78);
      const flightDuration = Math.max(0.22, target.dist / speed);
      const aoeRadius = (def.aoeRadiusTiles ?? 2.0) * TILE_SIZE;

      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'lob_bomb',
        x: caster.x,
        y: caster.y,
        targetX: target.x,
        targetY: target.y,
        vx: (target.x - caster.x) / flightDuration,
        vy: (target.y - caster.y) / flightDuration,
        angle,
        radius: 12,
        damage: def.baseDmg,
        speed,
        maxRange: rangePx,
        flightDuration,
        lobbed: true,
        pierceWalls: true,
        pierceTargets: true,
        aoeRadius,
        colorHex: def.colorHex,
      });

      ctx.emitEvent({
        type: 'melee',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'jester': {
      // Chaos Arsenal: randomly switches between shotgun (5t falloff), collimated gun (7.2t flat 880), and slash (3.2t 105-deg 980)
      const mode = caster.jesterMode;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Lucky Draw damage surge: +60% damage for 3s.
      const surging =
        caster.gadgetId === 'jester_luckydraw' &&
        caster.gadget.active &&
        caster.gadget.charge > 1;
      const dmgMult = surging ? caster.gadget.charge : 1;

      if (mode === 'shotgun') {
        const shotgunRange = 5.0 * TILE_SIZE;
        const speed = 700;
        const spread = [-0.28, -0.14, 0, 0.14, 0.28];
        for (let i = 0; i < spread.length; i++) {
          const a = angle + spread[i];
          const pCos = Math.cos(a);
          const pSin = Math.sin(a);
          ctx.spawnProjectile({
            ownerId: caster.id,
            team: caster.team,
            classId: caster.classId,
            kind: 'jester_shot',
            x: caster.x + pCos * 18,
            y: caster.y + pSin * 18,
            vx: pCos * speed,
            vy: pSin * speed,
            angle: a,
            radius: 7,
            damage: Math.round(300 * dmgMult),
            speed,
            maxRange: shotgunRange,
            falloffExp: 2.2,
            minDamageRatio: 0.15,
            colorHex: i % 2 === 0 ? def.colorHex : def.accentHex,
          });
        }
        ctx.emitEvent({
          type: 'laser',
          x: caster.x,
          y: caster.y,
          classId: caster.classId,
          team: caster.team,
        });
      } else if (mode === 'gun') {
        const gunRange = 7.2 * TILE_SIZE;
        const speed = 820;
        ctx.spawnProjectile({
          ownerId: caster.id,
          team: caster.team,
          classId: caster.classId,
          kind: 'jester_shot',
          x: caster.x + cos * 18,
          y: caster.y + sin * 18,
          vx: cos * speed,
          vy: sin * speed,
          angle,
          radius: 9,
          damage: Math.round(880 * dmgMult),
          speed,
          maxRange: gunRange,
          colorHex: def.accentHex,
        });
        ctx.emitEvent({
          type: 'laser',
          x: caster.x,
          y: caster.y,
          classId: caster.classId,
          team: caster.team,
        });
      } else {
        // 'slash': 3.2t 105-deg cleave (980 dmg + crate dmg + brief 0.45s speed buff)
        const slashRange = 3.2 * TILE_SIZE;
        const coneHalfRad = (105 * Math.PI) / 360;
        caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 0.45);

        ctx.spawnProjectile({
          ownerId: caster.id,
          team: caster.team,
          classId: caster.classId,
          kind: 'jester_slash',
          x: caster.x,
          y: caster.y,
          angle,
          damage: Math.round(980 * dmgMult),
          maxRange: slashRange,
          aoeRadius: slashRange,
          flightDuration: 0.18,
          pierceTargets: true,
          colorHex: def.colorHex,
        });

        const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, slashRange);
        for (let i = 0; i < nearby.length; i++) {
          const target = nearby[i];
          if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
          const dx = target.x - caster.x;
          const dy = target.y - caster.y;
          const dist = Math.hypot(dx, dy);
          if (dist > slashRange + (target.radius ?? 19.2)) continue;
          const angleToTarget = Math.atan2(dy, dx);
          if (dist > 16 && normalizeAngleDiff(angleToTarget, angle) > coneHalfRad) {
            continue;
          }
          if (!ctx.map.hasLineOfSight(caster.x, caster.y, target.x, target.y)) {
            continue;
          }
          ctx.applyDamage(target, Math.round(980 * dmgMult), caster, false);
        }

        ctx.damageCratesInCone(
          caster.x,
          caster.y,
          angle,
          slashRange,
          coneHalfRad,
          980
        );

        ctx.spawnParticles(
          caster.x + cos * 28,
          caster.y + sin * 28,
          8,
          def.colorHex,
          'spark',
          180,
          6,
          0.22
        );
        ctx.emitEvent({
          type: 'melee',
          x: caster.x,
          y: caster.y,
          classId: caster.classId,
          team: caster.team,
        });
      }

      caster.jesterMode = pickRandomJesterMode(caster.jesterMode);
      break;
    }

    case 'glitcher': {
      // Throws Shock Mine (800 dmg + 2.5s persistent electric hazard zone, 7.0t)
      const speed = def.projectileSpeed ?? 500;
      const target = resolveAimTarget(caster, input, angle, 48, rangePx, 0.8);
      const flightDuration = Math.max(0.18, target.dist / speed);
      const aoeRadius = 1.75 * TILE_SIZE;

      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'shock_mine_throw',
        x: caster.x,
        y: caster.y,
        targetX: target.x,
        targetY: target.y,
        vx: (target.x - caster.x) / flightDuration,
        vy: (target.y - caster.y) / flightDuration,
        angle,
        radius: 10,
        damage: def.baseDmg, // 800
        speed,
        maxRange: rangePx,
        flightDuration,
        lobbed: true,
        pierceWalls: true,
        pierceTargets: true,
        aoeRadius,
        colorHex: def.colorHex,
      });

      ctx.emitEvent({
        type: 'laser',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }
  }
}

/**
 * Executes a class's Super Ability at Level 1.
 */
export function executeSuperAbility(
  ctx: AbilityContext,
  caster: BrawlerState,
  input: InputState,
  rawAngle: number
): void {
  const angle = safeAngle(rawAngle, caster.aimAngle);
  const def = CLASSES[caster.classId];
  caster.superAnimTimer = 0.45;
  caster.attackAnimAngle = angle;
  caster.revealedTimer = Math.max(caster.revealedTimer ?? 0, 1.0);
  caster.aimAngle = angle;

  ctx.emitEvent({
    type: 'super',
    x: caster.x,
    y: caster.y,
    classId: caster.classId,
    team: caster.team,
  });

  switch (caster.classId) {
    case 'brawler': {
      // Whirlwind Spin: 1800 dmg AOE + 30% speed for 2s + destroys crates
      const radiusPx = (def.aoeRadiusTiles ?? 3.2) * TILE_SIZE;
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.0);

      ctx.spawnZone({
        ownerId: caster.id,
        team: caster.team,
        type: 'whirlwind',
        x: caster.x,
        y: caster.y,
        radius: radiusPx,
        duration: 0.45,
        tickInterval: 0.45,
        damagePerTick: 0, // Instant pulse below ensures reliable full hit
        colorHex: def.colorHex,
      });

      let hitCount = 0;
      const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, radiusPx);
      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
        const r = ctx.applyDamage(target, 1250, caster, true);
        if (r.dealt > 0) hitCount++;
      }

      if (hitCount > 0) {
        ctx.triggerHitStop(0.036);
      }
      ctx.destroyCratesInRadius(caster.x, caster.y, radiusPx);
      ctx.spawnParticles(caster.x, caster.y, 18, def.accentHex, 'ring', 240, 10, 0.4);
      ctx.addScreenShake(0.35);
      break;
    }

    case 'mech': {
      // Shockwave Slam: 780 dmg + knockback + 3s team shield + destroys crates
      const radiusPx = (def.aoeRadiusTiles ?? 4.0) * TILE_SIZE;
      const nearby = ctx.spatialGrid.queryRadius(caster.x, caster.y, radiusPx);
      let hitCount = 0;

      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === caster.team || !target.alive || target.jumpAirTimer > 0) continue;
        const r = ctx.applyDamage(target, 780, caster, true);
        if (r.dealt > 0) hitCount++;
        if (target.alive) {
          ctx.applyKnockback(target, caster.x, caster.y, 115);
        }
      }

      if (hitCount > 0) {
        ctx.triggerHitStop(0.04);
      }

      // 3s protective team shield
      for (let i = 0; i < ctx.brawlers.length; i++) {
        const ally = ctx.brawlers[i];
        if (!ally.alive || ally.team !== caster.team) continue;
        ally.shieldTimer = Math.max(ally.shieldTimer, 3.0);
        ally.shieldHp = Math.max(ally.shieldHp, 1500);
        ctx.spawnPopup(ally.x, ally.y - 26, 'SHIELD', 1500, 'shield', def.accentHex);
      }

      ctx.destroyCratesInRadius(caster.x, caster.y, radiusPx);
      ctx.spawnParticles(caster.x, caster.y, 20, def.colorHex, 'ring', 280, 12, 0.45);
      ctx.addScreenShake(0.45);
      break;
    }

    case 'medic': {
      // Heal Drone: 600 HP/s in 3.5-tile green ring for 4s
      const radiusPx = (def.aoeRadiusTiles ?? 3.5) * TILE_SIZE;
      const throwMax = 6.0 * TILE_SIZE;
      let targetPos: { x: number; y: number };

      if (input.autoAim && Math.hypot(input.aimX, input.aimY) <= 1.5) {
        // Smart auto-aim: drop on lowest-HP injured ally within 6 tiles, or self
        let bestTarget: BrawlerState = caster;
        let lowestRatio = caster.hp / caster.maxHp;
        for (let i = 0; i < ctx.brawlers.length; i++) {
          const ally = ctx.brawlers[i];
          if (!ally.alive || ally.team !== caster.team) continue;
          const dist = Math.hypot(ally.x - caster.x, ally.y - caster.y);
          if (dist > throwMax) continue;
          const ratio = ally.hp / ally.maxHp;
          if (ratio < lowestRatio) {
            lowestRatio = ratio;
            bestTarget = ally;
          }
        }
        targetPos = clampWorld(bestTarget.x, bestTarget.y, 24);
      } else {
        const resolved = resolveAimTarget(caster, input, angle, 0, throwMax, 0.6);
        targetPos = { x: resolved.x, y: resolved.y };
      }

      ctx.spawnZone({
        ownerId: caster.id,
        team: caster.team,
        type: 'heal_ring',
        x: targetPos.x,
        y: targetPos.y,
        radius: radiusPx,
        duration: 4.0,
        tickInterval: 0.5,
        tickTimer: 0.05, // Trigger first tick promptly
        healPerTick: 270, // 540 HP/s
        colorHex: def.colorHex,
      });

      ctx.spawnParticles(targetPos.x, targetPos.y, 14, def.accentHex, 'circle', 120, 8, 0.45);
      ctx.emitEvent({
        type: 'heal',
        x: targetPos.x,
        y: targetPos.y,
        classId: caster.classId,
        team: caster.team,
      });
      break;
    }

    case 'assassin': {
      // Shadow Smoke Nova: 3.4t smoke cloud, 2.5s invis + speed, breaks crates in 2.4t, 8 piercing venom shurikens (4.8t, 620 spd, 680 dmg)
      const smokeRadius = 3.4 * TILE_SIZE;
      const shurikenRange = 4.8 * TILE_SIZE;
      const shurikenSpeed = 620;

      caster.invisTimer = Math.max(caster.invisTimer, 2.5);
      caster.speedBuffTimer = Math.max(caster.speedBuffTimer, 2.5);
      caster.revealedTimer = 0;
      caster.attackAnimTimer = 0;
      caster.hitFlashTimer = 0;

      const smokeZone = ctx.spawnZone({
        ownerId: caster.id,
        team: caster.team,
        type: 'cyber_box',
        x: caster.x,
        y: caster.y,
        radius: smokeRadius,
        duration: 2.5,
        tickInterval: 2.5,
        damagePerTick: 0,
        colorHex: def.colorHex,
        jesterOutcome: 'smoke_invis',
        telegraphLabel: 'SMOKE NOVA',
      });
      smokeZone.triggered = true; // Visual smoke cloud only; do not run Jester Cyber-Box trigger on expiry

      ctx.destroyCratesInRadius(caster.x, caster.y, 2.4 * TILE_SIZE);

      const count = 8;
      for (let i = 0; i < count; i++) {
        const a = angle + (Math.PI * 2 * i) / count;
        const sCos = Math.cos(a);
        const sSin = Math.sin(a);
        ctx.spawnProjectile(
          {
            ownerId: caster.id,
            team: caster.team,
            classId: caster.classId,
            kind: 'venom_shuriken',
            x: caster.x + sCos * 18,
            y: caster.y + sSin * 18,
            vx: sCos * shurikenSpeed,
            vy: sSin * shurikenSpeed,
            angle: a,
            radius: 12,
            damage: 760,
            speed: shurikenSpeed,
            maxRange: shurikenRange,
            pierceTargets: true,
            pierceWalls: false,
            colorHex: def.accentHex,
          },
          true
        );
      }

      ctx.spawnPopup(caster.x, caster.y - 30, 'SMOKE NOVA', 0, 'status', '#c084fc');
      ctx.spawnParticles(caster.x, caster.y, 22, def.colorHex, 'circle', 160, 12, 0.45);
      ctx.addScreenShake(0.25);
      break;
    }

    case 'hunter': {
      // Laser Pierce: 2200 dmg piercing beam through walls & foes (11.0 tiles, destroys crates)
      const rangePx = 11.0 * TILE_SIZE;
      const speed = 2400;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      ctx.spawnProjectile(
        {
          ownerId: caster.id,
          team: caster.team,
          classId: caster.classId,
          kind: 'laser_pierce',
          x: caster.x + cos * 16,
          y: caster.y + sin * 16,
          vx: cos * speed,
          vy: sin * speed,
          angle,
          radius: 18,
          damage: 1850,
          speed,
          maxRange: rangePx,
          pierceWalls: true,
          pierceTargets: true,
          destroysCrates: true,
          colorHex: def.colorHex,
        },
        true
      );

      ctx.emitEvent({
        type: 'laser',
        x: caster.x,
        y: caster.y,
        classId: caster.classId,
        team: caster.team,
      });
      ctx.addScreenShake(0.35);
      break;
    }

    case 'hazard': {
      // Cluster Barrage: 1250 dmg cap fragmented area + destroys crates + Burn (90 / 0.75s)
      const maxRange = 7.0 * TILE_SIZE;
      const target = resolveAimTarget(caster, input, angle, 64, maxRange, 0.85);
      const telegraphRadius = 3.2 * TILE_SIZE;
      const barrageGroupId = ctx.nextGroupId();

      ctx.spawnZone(
        {
          ownerId: caster.id,
          team: caster.team,
          type: 'cluster_telegraph',
          x: target.x,
          y: target.y,
          radius: telegraphRadius,
          duration: 0.6,
          tickInterval: 1.0,
          damagePerTick: 0,
          colorHex: def.colorHex,
          telegraphLabel: 'CLUSTER',
        },
        barrageGroupId
      );

      // Center + 4 radial bomblets
      const offsets = [
        { dx: 0, dy: 0, dur: 0.55 },
        { dx: 64, dy: 0, dur: 0.62 },
        { dx: -64, dy: 0, dur: 0.64 },
        { dx: 0, dy: 64, dur: 0.68 },
        { dx: 0, dy: -64, dur: 0.72 },
      ];

      for (let i = 0; i < offsets.length; i++) {
        const off = offsets[i];
        const land = clampWorld(target.x + off.dx, target.y + off.dy, 20);
        const dur = off.dur;
        ctx.spawnProjectile(
          {
            ownerId: caster.id,
            team: caster.team,
            classId: caster.classId,
            kind: 'cluster_bomblet',
            x: caster.x,
            y: caster.y,
            targetX: land.x,
            targetY: land.y,
            vx: (land.x - caster.x) / dur,
            vy: (land.y - caster.y) / dur,
            angle: Math.atan2(land.y - caster.y, land.x - caster.x),
            radius: 12,
            damage: 480, // Capped at 1250 per target per barrage group
            speed: Math.hypot(land.x - caster.x, land.y - caster.y) / dur,
            maxRange: maxRange + 96,
            flightDuration: dur,
            lobbed: true,
            pierceWalls: true,
            pierceTargets: true,
            destroysCrates: true,
            aoeRadius: 1.75 * TILE_SIZE,
            colorHex: def.accentHex,
          },
          true,
          barrageGroupId
        );
      }
      break;
    }

    case 'jester': {
      // Random Cyber-Box: telegraphs one of 4 outcomes fairly before triggering
      const outcome = pickFairJesterOutcome(
        caster.jesterBoxState.outcome,
        caster.hp / Math.max(1, caster.maxHp)
      );
      const telegraph = JESTER_TELEGRAPHS[outcome];
      const target = resolveAimTarget(caster, input, angle, 0, 4.5 * TILE_SIZE, 0.5);
      const telegraphDur = 0.65;
      const boxRadius = (def.aoeRadiusTiles ?? 2.8) * TILE_SIZE;

      caster.jesterBoxState.active = true;
      caster.jesterBoxState.outcome = outcome;
      caster.jesterBoxState.telegraph = telegraph;
      caster.jesterBoxState.telegraphTimer = telegraphDur;
      caster.jesterBoxState.x = target.x;
      caster.jesterBoxState.y = target.y;
      caster.jesterBoxTelegraph = telegraph;

      ctx.spawnZone({
        ownerId: caster.id,
        team: caster.team,
        type: 'cyber_box',
        x: target.x,
        y: target.y,
        radius: boxRadius,
        duration: telegraphDur,
        tickInterval: 1.0,
        damagePerTick: 0,
        colorHex: def.colorHex,
        jesterOutcome: outcome,
        telegraphLabel: telegraph,
      });

      ctx.spawnPopup(
        caster.x,
        caster.y - 34,
        `BOX: ${telegraph}`,
        0,
        'status',
        def.accentHex
      );
      break;
    }

    case 'glitcher': {
      // Gravity Well: 4-tile vortex pulling enemies inward gently (walkable out) for 2s + 900 dmg
      const maxRange = 7.0 * TILE_SIZE;
      const target = resolveAimTarget(caster, input, angle, 48, maxRange, 0.8);
      const radiusPx = (def.aoeRadiusTiles ?? 4.0) * TILE_SIZE;

      ctx.spawnZone({
        ownerId: caster.id,
        team: caster.team,
        type: 'gravity_well',
        x: target.x,
        y: target.y,
        radius: radiusPx,
        duration: 2.0,
        tickInterval: 0.5,
        tickTimer: 0.25,
        damagePerTick: 162.5, // 4 ticks * 162.5 = 650 dmg
        pullForce: 82, // Max pull at core (~82 px/s, radial falloff) so even slowest 160 px/s mech walks out
        slowFactor: 0.1,
        colorHex: def.accentHex,
        telegraphLabel: 'GRAV WELL',
      });

      ctx.spawnParticles(target.x, target.y, 18, def.colorHex, 'ring', 160, 10, 0.45);
      break;
    }
  }
}

/**
 * Triggers a Jester Cyber-Box zone's telegraphed outcome when its timer expires.
 */
export function triggerJesterCyberBox(
  ctx: AbilityContext,
  zone: ZoneState,
  owner: BrawlerState | undefined
): void {
  const outcome = zone.jesterOutcome ?? 'plasma_blast';
  const def = CLASSES.jester;

  if (owner) {
    owner.jesterBoxState.active = false;
    owner.jesterBoxState.telegraphTimer = 0;
    owner.jesterBoxTelegraph = '';
  }

  switch (outcome) {
    case 'smoke_invis': {
      if (owner && owner.alive) {
        owner.invisTimer = Math.max(owner.invisTimer, 3.5);
        owner.speedBuffTimer = Math.max(owner.speedBuffTimer, 2.0);
        owner.revealedTimer = 0;
        owner.attackAnimTimer = 0;
        owner.superAnimTimer = 0;
        owner.hitFlashTimer = 0;
        ctx.spawnPopup(owner.x, owner.y - 30, 'SMOKE INVIS', 0, 'status', '#c084fc');
      }
      ctx.spawnParticles(zone.x, zone.y, 20, '#a855f7', 'circle', 140, 14, 0.55);
      ctx.emitEvent({ type: 'flash', x: zone.x, y: zone.y, classId: 'jester', team: zone.team });
      break;
    }

    case 'stun_pulse': {
      const stunRadius = 3.5 * TILE_SIZE;
      const nearby = ctx.spatialGrid.queryRadius(zone.x, zone.y, stunRadius);
      let hitCount = 0;
      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === zone.team || !target.alive || target.jumpAirTimer > 0) continue;
        if (target.spawnShieldTimer > 0) continue;
        if (owner) {
          const r = ctx.applyDamage(target, 900, owner, true);
          if (r.dealt > 0) hitCount++;
        }
        if (target.alive) {
          target.stunTimer = Math.max(target.stunTimer, 1.5);
          ctx.spawnPopup(target.x, target.y - 26, 'STUNNED', 0, 'status', '#fde047');
        }
      }
      if (hitCount > 0) ctx.triggerHitStop(0.036);
      ctx.spawnParticles(zone.x, zone.y, 18, '#fde047', 'ring', 240, 11, 0.4);
      ctx.emitEvent({ type: 'bomb', x: zone.x, y: zone.y, classId: 'jester', team: zone.team });
      ctx.addScreenShake(0.3);
      break;
    }

    case 'speed_heal': {
      if (owner && owner.alive) {
        owner.speedBuffTimer = Math.max(owner.speedBuffTimer, 3.0);
        ctx.applyHeal(owner, 1500, owner, false);
      }
      const allies = ctx.spatialGrid.queryRadius(zone.x, zone.y, 3.2 * TILE_SIZE);
      for (let i = 0; i < allies.length; i++) {
        const ally = allies[i];
        if (ally.team !== zone.team || !ally.alive || ally.id === zone.ownerId) continue;
        ally.speedBuffTimer = Math.max(ally.speedBuffTimer, 2.5);
        if (owner) ctx.applyHeal(ally, 750, owner, false);
      }
      ctx.spawnParticles(zone.x, zone.y, 16, '#22f59a', 'circle', 160, 9, 0.45);
      ctx.emitEvent({ type: 'heal', x: zone.x, y: zone.y, classId: 'jester', team: zone.team });
      break;
    }

    case 'plasma_blast': {
      const blastRadius = 3.2 * TILE_SIZE;
      const nearby = ctx.spatialGrid.queryRadius(zone.x, zone.y, blastRadius);
      let hitCount = 0;
      for (let i = 0; i < nearby.length; i++) {
        const target = nearby[i];
        if (target.team === zone.team || !target.alive || target.jumpAirTimer > 0) continue;
        if (owner) {
          const r = ctx.applyDamage(target, 1600, owner, true);
          if (r.dealt > 0) hitCount++;
        }
      }
      if (hitCount > 0) ctx.triggerHitStop(0.042);
      ctx.destroyCratesInRadius(zone.x, zone.y, blastRadius);
      ctx.spawnParticles(zone.x, zone.y, 24, def.colorHex, 'spark', 290, 10, 0.45);
      ctx.emitEvent({ type: 'bomb', x: zone.x, y: zone.y, classId: 'jester', team: zone.team });
      ctx.addScreenShake(0.45);
      break;
    }
  }
}
