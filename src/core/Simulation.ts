import { CLASS_ORDER, CLASSES } from '../data/classes';
import { GADGETS_BY_CLASS } from '../data/gadgets';
import {
  BLUE_SPAWNS,
  GRID_HEIGHT,
  GRID_WIDTH,
  RED_SPAWNS,
  TILE_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from '../data/maps';
import {
  type AbilityContext,
  executeAutoAttack,
  executeSuperAbility,
  pickRandomJesterMode,
  triggerJesterCyberBox,
} from '../entities/ClassAbilities';
import { executeGadget } from '../entities/GadgetAbilities';
import type {
  BrawlerState,
  ClassId,
  CrateRespawnEntry,
  DamagePopup,
  GadgetId,
  InputState,
  ISimulationEngine,
  KillFeedEntry,
  MatchConfig,
  MatchState,
  ParticleShape,
  ParticleState,
  PopupKind,
  ProjectileKind,
  ProjectileState,
  SimulationEvent,
  SimulationSnapshot,
  TeamId,
  TeamSize,
  ZoneState,
  ZoneType,
} from '../types';
import {
  BRAWLER_RADIUS,
  FLASH_COOLDOWN_SEC,
  FLASH_RANGE_TILES,
  MapEngine,
} from './MapEngine';
import { ObjectPool, type PoolStats } from './Pool';
import { SpatialGrid } from './SpatialGrid';

export const FIXED_DT = 1 / 60;

/** Smallest signed difference between two angles, in radians. */
function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}
const CORE_SPAWN_INTERVAL_SEC = 7.0;
const CORE_WIN_COUNT = 10;
const CORE_COUNTDOWN_SEC = 15.0;
const RESPAWN_DELAY_SEC = 4.0;
const MATCH_DURATION_CORE_GRAB = 150;
const MATCH_DURATION_BOUNTY = 120;

const BOT_NAMES_BLUE = ['VALKYRIE', 'APEX-7', 'VORTEX'];
const BOT_NAMES_RED = ['KRAKEN', 'PHANTOM', 'CIPHER'];

function createEmptyProjectile(): ProjectileState {
  return {
    id: '',
    ownerId: '',
    team: 'blue',
    classId: 'brawler',
    kind: 'medic_bolt',
    x: 0,
    y: 0,
    prevX: 0,
    prevY: 0,
    vx: 0,
    vy: 0,
    startX: 0,
    startY: 0,
    targetX: 0,
    targetY: 0,
    angle: 0,
    radius: 8,
    damage: 0,
    healAmount: 0,
    speed: 0,
    maxRange: 0,
    traveled: 0,
    elapsed: 0,
    flightDuration: 0,
    lobbed: false,
    pierceWalls: false,
    pierceTargets: false,
    destroysCrates: false,
    aoeRadius: 0,
    hitIds: [],
    colorHex: '#ffffff',
    alive: false,
    falloffExp: undefined,
    minDamageRatio: undefined,
  };
}

function resetProjectile(p: ProjectileState): void {
  p.id = '';
  p.ownerId = '';
  p.x = 0;
  p.y = 0;
  p.prevX = 0;
  p.prevY = 0;
  p.vx = 0;
  p.vy = 0;
  p.startX = 0;
  p.startY = 0;
  p.targetX = 0;
  p.targetY = 0;
  p.angle = 0;
  p.radius = 8;
  p.damage = 0;
  p.healAmount = 0;
  p.speed = 0;
  p.maxRange = 0;
  p.traveled = 0;
  p.elapsed = 0;
  p.flightDuration = 0;
  p.lobbed = false;
  p.pierceWalls = false;
  p.pierceTargets = false;
  p.destroysCrates = false;
  p.aoeRadius = 0;
  p.hitIds.length = 0;
  p.colorHex = '#ffffff';
  p.alive = false;
  p.falloffExp = undefined;
  p.minDamageRatio = undefined;
}

function createEmptyZone(): ZoneState {
  return {
    id: '',
    ownerId: '',
    team: 'blue',
    type: 'heal_ring',
    x: 0,
    y: 0,
    radius: 48,
    elapsed: 0,
    duration: 1,
    tickInterval: 0.5,
    tickTimer: 0.5,
    damagePerTick: 0,
    healPerTick: 0,
    pullForce: 0,
    stunDuration: 0,
    slowFactor: 0,
    colorHex: '#22f59a',
    triggered: false,
    jesterOutcome: undefined,
    telegraphLabel: undefined,
  };
}

function resetZone(z: ZoneState): void {
  z.id = '';
  z.ownerId = '';
  z.x = 0;
  z.y = 0;
  z.radius = 48;
  z.elapsed = 0;
  z.duration = 1;
  z.tickInterval = 0.5;
  z.tickTimer = 0.5;
  z.damagePerTick = 0;
  z.healPerTick = 0;
  z.pullForce = 0;
  z.stunDuration = 0;
  z.slowFactor = 0;
  z.colorHex = '#22f59a';
  z.triggered = false;
  z.jesterOutcome = undefined;
  z.telegraphLabel = undefined;
}

function createEmptyPopup(): DamagePopup {
  return {
    id: '',
    x: 0,
    y: 0,
    vy: -42,
    text: '',
    value: 0,
    kind: 'damage',
    colorHex: '#ffffff',
    elapsed: 0,
    duration: 0.75,
  };
}

function resetPopup(p: DamagePopup): void {
  p.id = '';
  p.x = 0;
  p.y = 0;
  p.vy = -42;
  p.text = '';
  p.value = 0;
  p.kind = 'damage';
  p.colorHex = '#ffffff';
  p.elapsed = 0;
  p.duration = 0.75;
}

function createEmptyParticle(): ParticleState {
  return {
    id: '',
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    size: 6,
    endSize: 0,
    colorHex: '#ffffff',
    alpha: 1,
    elapsed: 0,
    duration: 0.35,
    shape: 'circle',
    rotation: 0,
    vRot: 0,
  };
}

function resetParticle(p: ParticleState): void {
  p.id = '';
  p.x = 0;
  p.y = 0;
  p.vx = 0;
  p.vy = 0;
  p.size = 6;
  p.endSize = 0;
  p.colorHex = '#ffffff';
  p.alpha = 1;
  p.elapsed = 0;
  p.duration = 0.35;
  p.shape = 'circle';
  p.rotation = 0;
  p.vRot = 0;
}

function distanceToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function pickSpawnIndices(teamSize: TeamSize): number[] {
  if (teamSize === 1) return [1];
  if (teamSize === 2) return [0, 2];
  return [0, 1, 2];
}

function createDefaultConfig(): MatchConfig {
  return {
    playerClassId: 'brawler',
    playerGadgetId: 'brawler_grapple',
    teamSize: 3,
    mapId: 'cavern',
    mode: 'core_grab',
    difficulty: 'normal',
    botComp: 'balanced',
    playerName: 'PLAYER',
  };
}

const NEUTRAL_INPUT: InputState = {
  moveX: 0,
  moveY: 0,
  aimX: 0,
  aimY: 0,
  aimAngle: 0,
  isAiming: false,
  attackPressed: false,
  attackJustPressed: false,
  superPressed: false,
  superJustPressed: false,
  flashJustPressed: false,
  gadgetJustPressed: false,
  autoAim: false,
};

export interface SimulationPoolStats {
  projectiles: PoolStats;
  zones: PoolStats;
  popups: PoolStats;
  particles: PoolStats;
}

/**
 * Fixed-60Hz combat simulation engine implementing ISimulationEngine.
 * Uses pre-allocated ObjectPools and a SpatialGrid for zero-allocation combat ticks.
 */
export class Simulation implements ISimulationEngine, AbilityContext {
  public readonly map: MapEngine;
  public readonly spatialGrid: SpatialGrid;
  public readonly state: MatchState;

  private readonly projectilePool = new ObjectPool<ProjectileState>(
    256,
    createEmptyProjectile,
    resetProjectile,
    512
  );
  private readonly zonePool = new ObjectPool<ZoneState>(
    128,
    createEmptyZone,
    resetZone,
    256
  );
  private readonly popupPool = new ObjectPool<DamagePopup>(
    128,
    createEmptyPopup,
    resetPopup,
    256
  );
  private readonly particlePool = new ObjectPool<ParticleState>(
    512,
    createEmptyParticle,
    resetParticle,
    1024
  );

  private readonly events: SimulationEvent[] = [];
  private readonly brawlerById = new Map<string, BrawlerState>();
  private readonly spawnIndexById = new Map<string, number>();
  private readonly superProjectileIds = new Set<string>();
  private readonly projectileGroupById = new Map<string, string>();
  private readonly barrageTargetDmg = new Map<string, number>();
  private botInputs: Map<string, InputState> = new Map();
  /** The player's input for the current step (gadget firing needs it). */
  private pendingPlayerInput: InputState = NEUTRAL_INPUT;
  private idSeq = 1;
  private snapshot: SimulationSnapshot;

  constructor() {
    this.map = new MapEngine('cavern');
    this.spatialGrid = new SpatialGrid();

    const defaultConfig = createDefaultConfig();
    this.state = {
      config: defaultConfig,
      phase: 'lobby',
      elapsed: 0,
      countdownTimer: 0,
      matchTimeRemaining: MATCH_DURATION_CORE_GRAB,
      blueScore: 0,
      redScore: 0,
      blueCountdownTimer: 0,
      redCountdownTimer: 0,
      winCores: CORE_WIN_COUNT,
      winBountyScore: 15,
      mapId: 'cavern',
      grid: this.map.grid,
      crateHp: this.map.crateHp,
      crateRespawns: [],
      coreSpawnTimer: CORE_SPAWN_INTERVAL_SEC,
      brawlers: [],
      projectiles: this.projectilePool.active,
      zones: this.zonePool.active,
      cores: [],
      popups: this.popupPool.active,
      particles: this.particlePool.active,
      killFeed: [],
      winner: null,
      endReason: '',
      screenShake: 0,
    };

    this.map.onCrateDestroyed((col, row) => {
      if (this.state.phase !== 'playing' && this.state.phase !== 'countdown') {
        return;
      }
      for (let i = 0; i < this.state.crateRespawns.length; i++) {
        const existing = this.state.crateRespawns[i];
        if (existing.col === col && existing.row === row) {
          return;
        }
      }
      const total = 5 + Math.random() * 5;
      const entry: CrateRespawnEntry = {
        col,
        row,
        remaining: total,
        total,
      };
      this.state.crateRespawns.push(entry);
    });

    this.snapshot = this.buildSnapshotRef();
  }

  public get mapEngine(): MapEngine {
    return this.map;
  }

  public get brawlers(): BrawlerState[] {
    return this.state.brawlers;
  }

  public setBotInputs(inputs: Map<string, InputState>): void {
    this.botInputs = inputs;
  }

  public getPoolStats(): SimulationPoolStats {
    return {
      projectiles: this.projectilePool.getStats(),
      zones: this.zonePool.getStats(),
      popups: this.popupPool.getStats(),
      particles: this.particlePool.getStats(),
    };
  }

  public nextGroupId(): string {
    return `grp_${this.idSeq++}`;
  }

  private nextEntityId(prefix: string): string {
    return `${prefix}_${this.idSeq++}`;
  }

  public startMatch(config: MatchConfig): void {
    this.state.config = { ...config };
    this.state.mapId = config.mapId;
    this.map.loadMap(config.mapId);
    this.state.grid = this.map.grid;
    this.state.crateHp = this.map.crateHp;
    this.state.crateRespawns = [];

    this.projectilePool.releaseAll();
    this.zonePool.releaseAll();
    this.popupPool.releaseAll();
    this.particlePool.releaseAll();
    this.brawlerById.clear();
    this.spawnIndexById.clear();
    this.superProjectileIds.clear();
    this.projectileGroupById.clear();
    this.barrageTargetDmg.clear();
    this.botInputs = new Map();
    this.events.length = 0;

    this.state.phase = 'countdown';
    this.state.elapsed = 0;
    this.state.countdownTimer = 3.0;
    this.state.matchTimeRemaining =
      config.mode === 'core_grab'
        ? MATCH_DURATION_CORE_GRAB
        : MATCH_DURATION_BOUNTY;
    this.state.blueScore = 0;
    this.state.redScore = 0;
    this.state.blueCountdownTimer = 0;
    this.state.redCountdownTimer = 0;
    this.state.winCores = CORE_WIN_COUNT;
    this.state.winBountyScore =
      config.teamSize === 1 ? 7 : config.teamSize === 2 ? 12 : 15;
    this.state.coreSpawnTimer = 2.0;
    this.state.brawlers = [];
    this.state.cores = [];
    this.state.killFeed = [];
    this.state.crateRespawns = [];
    this.state.winner = null;
    this.state.endReason = '';
    this.state.screenShake = 0;

    this.spawnTeams(config);
    this.spatialGrid.rebuild(this.state.brawlers);
    this.map.updateStealth(this.state.brawlers, this.spatialGrid);
    this.syncSnapshot();
  }

  public resetToLobby(): void {
    this.projectilePool.releaseAll();
    this.zonePool.releaseAll();
    this.popupPool.releaseAll();
    this.particlePool.releaseAll();
    this.brawlerById.clear();
    this.spawnIndexById.clear();
    this.superProjectileIds.clear();
    this.projectileGroupById.clear();
    this.barrageTargetDmg.clear();
    this.state.brawlers = [];
    this.state.cores = [];
    this.state.killFeed = [];
    this.state.crateRespawns = [];
    this.state.phase = 'lobby';
    this.state.winner = null;
    this.state.endReason = '';
    this.state.screenShake = 0;
    this.syncSnapshot();
  }

  private spawnTeams(config: MatchConfig): void {
    const spawnIndices = pickSpawnIndices(config.teamSize);
    const blueClasses = this.pickTeamClasses(
      config.teamSize,
      config.botComp,
      config.playerClassId,
      true
    );
    const redClasses = this.pickTeamClasses(
      config.teamSize,
      config.botComp,
      config.playerClassId,
      false
    );

    for (let i = 0; i < config.teamSize; i++) {
      const spawnIdx = spawnIndices[i];
      const blueTile = BLUE_SPAWNS[spawnIdx];
      const isPlayer = i === 0;
      const blueId = isPlayer ? 'player' : `blue_${i}`;
      const blueName = isPlayer
        ? config.playerName || 'YOU'
        : BOT_NAMES_BLUE[i % BOT_NAMES_BLUE.length];

      const blueBrawler = this.createBrawler(
        blueId,
        blueName,
        'blue',
        blueClasses[i],
        isPlayer,
        blueTile.x * TILE_SIZE + TILE_SIZE * 0.5,
        blueTile.y * TILE_SIZE + TILE_SIZE * 0.5,
        -Math.PI / 2,
        isPlayer
          ? config.playerGadgetId
          : this.pickBotGadget(blueClasses[i])
      );
      this.state.brawlers.push(blueBrawler);
      this.brawlerById.set(blueId, blueBrawler);
      this.spawnIndexById.set(blueId, spawnIdx);

      const redTile = RED_SPAWNS[spawnIdx];
      const redId = `red_${i}`;
      const redName = BOT_NAMES_RED[i % BOT_NAMES_RED.length];
      const redBrawler = this.createBrawler(
        redId,
        redName,
        'red',
        redClasses[i],
        false,
        redTile.x * TILE_SIZE + TILE_SIZE * 0.5,
        redTile.y * TILE_SIZE + TILE_SIZE * 0.5,
        Math.PI / 2,
        this.pickBotGadget(redClasses[i])
      );
      this.state.brawlers.push(redBrawler);
      this.brawlerById.set(redId, redBrawler);
      this.spawnIndexById.set(redId, spawnIdx);
    }
  }

  private pickTeamClasses(
    teamSize: TeamSize,
    botComp: MatchConfig['botComp'],
    playerClassId: ClassId,
    isBlue: boolean
  ): ClassId[] {
    const result: ClassId[] = [];
    if (isBlue) {
      result.push(playerClassId);
    }
    if (botComp === 'balanced') {
      const frontline: ClassId[] = ['mech', 'brawler'];
      const support: ClassId[] = ['medic', 'glitcher'];
      const damage: ClassId[] = ['hunter', 'hazard', 'assassin', 'jester'];

      const pickUnused = (pool: ClassId[]): ClassId => {
        const candidates = pool.filter((c) => !result.includes(c));
        const src = candidates.length > 0 ? candidates : pool;
        return src[Math.floor(Math.random() * src.length)];
      };

      const roleOrder: ClassId[][] = [frontline, support, damage];
      while (result.length < teamSize) {
        const rolePool = roleOrder[result.length % roleOrder.length];
        result.push(pickUnused(rolePool));
      }
      return result;
    }

    while (result.length < teamSize) {
      const randomId =
        CLASS_ORDER[Math.floor(Math.random() * CLASS_ORDER.length)];
      result.push(randomId);
    }
    return result;
  }

  /** Bots pick a random gadget from their class's three options. */
  private pickBotGadget(classId: ClassId): GadgetId {
    const options = GADGETS_BY_CLASS[classId];
    return options[Math.floor(Math.random() * options.length)];
  }

  private createBrawler(
    id: string,
    name: string,
    team: TeamId,
    classId: ClassId,
    isPlayer: boolean,
    x: number,
    y: number,
    aimAngle: number,
    gadgetId: GadgetId
  ): BrawlerState {
    const def = CLASSES[classId];
    return {
      id,
      name,
      team,
      classId,
      isPlayer,
      x,
      y,
      prevX: x,
      prevY: y,
      vx: 0,
      vy: 0,
      aimAngle,
      hp: def.hp,
      maxHp: def.hp,
      ammo: def.maxAmmo,
      maxAmmo: def.maxAmmo,
      reloadTimer: 0,
      fireCooldown: 0,
      superCharge: 0,
      flashCooldown: 0,
      shieldTimer: 0,
      shieldHp: 0,
      speedBuffTimer: 0,
      invisTimer: 0,
      stunTimer: 0,
      alive: true,
      respawnTimer: 0,
      coresHeld: 0,
      kills: 0,
      deaths: 0,
      jesterCycle: 0,
      jesterMode: pickRandomJesterMode(),
      jesterBoxState: {
        active: false,
        outcome: null,
        telegraph: '',
        telegraphTimer: 0,
        x,
        y,
      },
      jesterBoxTelegraph: '',
      spawnProtectTimer: 5.0,
      visibleToEnemy: true,
      inBush: false,
      attackAnimAngle: aimAngle,
      superAnimTimer: 0,
      outOfCombatTimer: 0,
      isRegenerating: false,
      burnTimer: 0,
      burnTickTimer: 0,
      burnDamagePerTick: 0,
      burnSourceId: null,
      poisonTimer: 0,
      poisonTickTimer: 0,
      poisonDamagePerTick: 0,
      poisonSourceId: null,
      gadgetId,
      gadget: {
        cooldown: 0,
        activeTimer: 0,
        charge: 0,
        charge2: 0,
        charges: gadgetId === 'hunter_mines' ? 3 : 0,
        chargeRegen: 0,
        aimAngle,
        active: false,
      },
      radius: BRAWLER_RADIUS,
      dashTimer: 0,
      dashVx: 0,
      dashVy: 0,
      attackAnimTimer: 0,
      hitFlashTimer: 0,
      revealedTimer: 0,
      lastDamagedBy: null,
      damageDealt: 0,
    };
  }

  public step(
    dt: number,
    playerInput: InputState,
    botInputs?: Map<string, InputState>
  ): SimulationEvent[] {
    this.events.length = 0;
    if (botInputs) {
      this.botInputs = botInputs;
    }

    const stepDt = Math.max(0, Math.min(dt, 1 / 30));
    this.pendingPlayerInput = playerInput;
    if (this.state.phase === 'lobby' || this.state.phase === 'gameover') {
      this.updatePopups(stepDt);
      this.updateParticles(stepDt);
      this.state.screenShake = Math.max(0, this.state.screenShake - stepDt * 2.5);
      this.syncSnapshot();
      return this.events;
    }

    this.state.elapsed += stepDt;
    this.state.screenShake = Math.max(0, this.state.screenShake - stepDt * 2.8);

    // Record prev positions for render interpolation
    for (let i = 0; i < this.state.brawlers.length; i++) {
      const b = this.state.brawlers[i];
      b.prevX = b.x;
      b.prevY = b.y;
    }

    if (this.state.phase === 'countdown') {
      const prevCeil = Math.ceil(this.state.countdownTimer);
      this.state.countdownTimer = Math.max(0, this.state.countdownTimer - stepDt);
      const nextCeil = Math.ceil(this.state.countdownTimer);
      if (nextCeil !== prevCeil && nextCeil > 0) {
        this.emitEvent({ type: 'countdown', value: nextCeil });
      }
      if (this.state.countdownTimer <= 0) {
        this.state.phase = 'playing';
        this.emitEvent({ type: 'countdown', value: 0 });
      }
      this.syncSnapshot();
      return this.events;
    }

    // Active 'playing' phase
    this.state.matchTimeRemaining = Math.max(
      0,
      this.state.matchTimeRemaining - stepDt
    );

    // Rebuild spatial grid before processing actions
    this.spatialGrid.rebuild(this.state.brawlers);

    // Update brawlers (movement, timers, inputs, abilities, respawns)
    for (let i = 0; i < this.state.brawlers.length; i++) {
      const b = this.state.brawlers[i];
      const input = b.isPlayer
        ? playerInput
        : this.botInputs.get(b.id) ?? NEUTRAL_INPUT;
      this.updateBrawler(b, input, stepDt);
    }

    // Gadget cooldowns / active effects
    this.updateGadgets(stepDt);

    // Re-sync spatial grid after brawler movement before projectiles & stealth
    this.spatialGrid.rebuild(this.state.brawlers);

    // Update projectiles, zones, cores, crate respawns, status DoTs & regen, popups, particles
    this.updateProjectiles(stepDt);
    this.updateZones(stepDt);
    this.updateCores(stepDt);
    this.updateCrateRespawns(stepDt);
    this.updateStatusAndRegen(stepDt);
    this.updatePopups(stepDt);
    this.updateParticles(stepDt);

    // Update stealth visibility
    this.map.updateStealth(this.state.brawlers, this.spatialGrid);

    // Update game mode scoring & win conditions
    this.updateMatchRules(stepDt);

    this.syncSnapshot();
    return this.events;
  }

  /**
   * Ticks gadget cooldowns and active effects for every brawler, and fires
   * the gadget when the player (or a bot) requests it.
   */
  private updateGadgets(dt: number): void {
    const brawlers = this.state.brawlers;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      const g = b.gadget;

      if (g.cooldown > 0) {
        g.cooldown = Math.max(0, g.cooldown - dt);
      }
      if (g.activeTimer > 0) {
        g.activeTimer = Math.max(0, g.activeTimer - dt);
        if (g.activeTimer === 0) {
          g.active = false;
          if (b.gadgetId === 'mech_damagebank') {
            // Bank expired with un-released damage: drop it.
            g.charge = 0;
          }
          if (b.gadgetId === 'jester_twinchaos') {
            g.charges = 0;
          }
        }
      }

      // Sniper mines recharge one at a time; 15s per mine, 3s between plants.
      if (b.gadgetId === 'hunter_mines') {
        if (g.chargeRegen > 0) {
          g.chargeRegen = Math.max(0, g.chargeRegen - dt);
        }
        if (g.charges < 3 && g.chargeRegen === 0) {
          g.charges += 1;
          g.chargeRegen = 15;
        }
      }

      // Aegis Bulwark regenerates 500 HP/s while the shield is up.
      if (b.gadgetId === 'mech_bulwark' && g.active && b.alive) {
        g.charge2 += 500 * dt;
        if (g.charge2 >= 1) {
          const whole = Math.floor(g.charge2);
          g.charge2 -= whole;
          this.applyHeal(b, whole, b, false);
        }
      }

      // Fire the gadget when requested.
      const input = b.isPlayer
        ? this.pendingPlayerInput
        : this.botInputs.get(b.id);
      if (!input || !input.gadgetJustPressed) continue;
      if (!b.alive || b.stunTimer > 0) continue;

      const angle = this.resolveCastAngle(b, input);
      executeGadget(this, b, input, angle);
    }
  }

  private updateBrawler(
    b: BrawlerState,
    input: InputState,
    dt: number
  ): void {
    if (!b.alive) {
      b.respawnTimer -= dt;
      if (b.respawnTimer <= 0) {
        this.respawnBrawler(b);
      }
      return;
    }

    const def = CLASSES[b.classId];

    // Tick status & helper timers
    b.flashCooldown = Math.max(0, b.flashCooldown - dt);
    b.fireCooldown = Math.max(0, b.fireCooldown - dt);
    b.spawnProtectTimer = Math.max(0, b.spawnProtectTimer - dt);
    b.shieldTimer = Math.max(0, b.shieldTimer - dt);
    if (b.shieldTimer <= 0) b.shieldHp = 0;
    b.speedBuffTimer = Math.max(0, b.speedBuffTimer - dt);
    b.invisTimer = Math.max(0, b.invisTimer - dt);
    b.stunTimer = Math.max(0, b.stunTimer - dt);
    b.attackAnimTimer = Math.max(0, (b.attackAnimTimer ?? 0) - dt);
    b.superAnimTimer = Math.max(0, b.superAnimTimer - dt);
    b.hitFlashTimer = Math.max(0, (b.hitFlashTimer ?? 0) - dt);
    b.revealedTimer = Math.max(0, (b.revealedTimer ?? 0) - dt);
    if (b.jesterBoxState.active) {
      b.jesterBoxState.telegraphTimer = Math.max(
        0,
        b.jesterBoxState.telegraphTimer - dt
      );
    }

    // Ammo reload (individual slot bar tracked continuously on 0..3 float)
    if (b.ammo < b.maxAmmo) {
      b.ammo = Math.min(b.maxAmmo, b.ammo + dt / def.reloadSec);
      const frac = b.ammo - Math.floor(b.ammo);
      b.reloadTimer = b.ammo < b.maxAmmo ? (1 - frac) * def.reloadSec : 0;
    } else {
      b.reloadTimer = 0;
    }

    // Stunned brawlers cannot act or move voluntarily
    if (b.stunTimer > 0) {
      b.vx = 0;
      b.vy = 0;
      b.dashTimer = 0;
      const resolved = this.map.resolveCircleMovement(b.x, b.y, b.radius ?? BRAWLER_RADIUS);
      b.x = resolved.x;
      b.y = resolved.y;
      return;
    }

    // Dash override (Neon Assassin Dual-Dagger Dash / Shadow Strike)
    if ((b.dashTimer ?? 0) > 0) {
      b.dashTimer = Math.max(0, (b.dashTimer ?? 0) - dt);
      b.vx = b.dashVx ?? 0;
      b.vy = b.dashVy ?? 0;
      const resolved = this.map.resolveCircleMovement(
        b.x + b.vx * dt,
        b.y + b.vy * dt,
        b.radius ?? BRAWLER_RADIUS
      );
      b.x = resolved.x;
      b.y = resolved.y;
      return;
    }

    // Normal movement
    let moveX = input.moveX;
    let moveY = input.moveY;
    const moveMag = Math.hypot(moveX, moveY);
    if (moveMag > 1) {
      moveX /= moveMag;
      moveY /= moveMag;
    }

    // Compute speed modifiers (Whirlwind/Jester +30% speed, Glitcher zone slow)
    let speedMult = b.speedBuffTimer > 0 ? 1.3 : 1.0;
    const slowPenalty = this.getZoneSlowAt(b);
    speedMult *= 1 - slowPenalty;

    const speed = def.moveSpeed * speedMult;
    b.vx = moveX * speed;
    b.vy = moveY * speed;

    if (moveMag > 0.01) {
      const resolved = this.map.resolveCircleMovement(
        b.x + b.vx * dt,
        b.y + b.vy * dt,
        b.radius ?? BRAWLER_RADIUS
      );
      b.x = resolved.x;
      b.y = resolved.y;
    } else {
      const resolved = this.map.resolveCircleMovement(
        b.x,
        b.y,
        b.radius ?? BRAWLER_RADIUS
      );
      b.x = resolved.x;
      b.y = resolved.y;
    }

    // Update aim angle when actively aiming
    if (input.isAiming) {
      b.aimAngle = input.aimAngle;
    } else if (moveMag > 0.25 && !b.isPlayer) {
      b.aimAngle = Math.atan2(moveY, moveX);
    }

    // Universal Flash (Space / Shift, 16s cooldown, 3.5-tile blink)
    if (input.flashJustPressed && b.flashCooldown <= 0) {
      const flashAngle =
        moveMag > 0.15 ? Math.atan2(moveY, moveX) : b.aimAngle;
      const dest = this.map.flashBlink(
        b.x,
        b.y,
        flashAngle,
        FLASH_RANGE_TILES,
        b.radius ?? BRAWLER_RADIUS
      );
      this.spawnParticles(b.x, b.y, 10, '#22e6ff', 'ring', 160, 7, 0.28);
      b.x = dest.x;
      b.y = dest.y;
      b.flashCooldown = FLASH_COOLDOWN_SEC;
      this.spawnParticles(b.x, b.y, 12, '#22e6ff', 'spark', 200, 7, 0.3);
      this.emitEvent({
        type: 'flash',
        x: b.x,
        y: b.y,
        classId: b.classId,
        team: b.team,
      });
    }

    // Super trigger
    if (input.superJustPressed && b.superCharge >= 1.0) {
      const castAngle = this.resolveCastAngle(b, input);
      b.superCharge = 0;
      b.outOfCombatTimer = 0;
      b.isRegenerating = false;
      executeSuperAbility(this, b, input, castAngle);
      return;
    }

    // Auto-Attack trigger
    // Damage Bank locks out auto-attacks while it is banking.
    const banking = b.gadgetId === 'mech_damagebank' && b.gadget.active;
    if (
      input.attackJustPressed &&
      b.ammo >= 1.0 &&
      b.fireCooldown <= 0 &&
      !banking
    ) {
      const castAngle = this.resolveCastAngle(b, input);
      const ammoSlotBefore = Math.floor(b.ammo);
      b.ammo = Math.max(0, b.ammo - 1.0);
      const frac = b.ammo - Math.floor(b.ammo);
      b.reloadTimer = (1 - frac) * def.reloadSec;
      // Adrenal Surge: +30% attack speed while active.
      const adrenaline =
        b.gadgetId === 'brawler_adrenaline' && b.gadget.active ? 0.7 : 1;
      b.fireCooldown = def.attackCooldownSec * adrenaline;
      b.attackAnimAngle = castAngle;
      b.attackAnimTimer = Math.max(
        0.24,
        Math.min(0.45, def.attackCooldownSec * 0.85)
      );
      b.outOfCombatTimer = 0;
      b.isRegenerating = false;
      executeAutoAttack(this, b, input, castAngle, ammoSlotBefore);

      // Twin Chaos: the next 3 attacks fire a bonus shot at 60% damage.
      if (b.gadgetId === 'jester_twinchaos' && b.gadget.charges > 0) {
        b.gadget.charges -= 1;
        if (b.gadget.charges === 0) {
          b.gadget.active = false;
          b.gadget.activeTimer = 0;
        }
        this.fireTwinChaosBonus(this, b, castAngle);
      }
    }
  }

  /** Twin Chaos: a bonus shot fired alongside the Jester's normal attack. */
  private fireTwinChaosBonus(
    ctx: AbilityContext,
    caster: BrawlerState,
    angle: number
  ): void {
    const def = CLASSES[caster.classId];
    const speed = 700;
    const range = 5.0 * TILE_SIZE;
    const spread = [-0.2, 0, 0.2];
    for (let i = 0; i < spread.length; i++) {
      const a = angle + spread[i];
      ctx.spawnProjectile({
        ownerId: caster.id,
        team: caster.team,
        classId: caster.classId,
        kind: 'jester_shot',
        x: caster.x + Math.cos(a) * 18,
        y: caster.y + Math.sin(a) * 18,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        angle: a,
        radius: 7,
        damage: Math.round(def.baseDmg * 0.6),
        speed,
        maxRange: range,
        falloffExp: 2.2,
        minDamageRatio: 0.15,
        colorHex: def.accentHex,
      });
    }
  }

  private getZoneSlowAt(b: BrawlerState): number {
    let maxSlow = 0;
    const zones = this.zonePool.active;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.team === b.team || z.slowFactor <= 0) continue;
      const dx = b.x - z.x;
      const dy = b.y - z.y;
      if (dx * dx + dy * dy <= z.radius * z.radius) {
        if (z.slowFactor > maxSlow) maxSlow = z.slowFactor;
      }
    }
    return maxSlow;
  }

  /**
   * Smart Auto-Aim: when `input.autoAim` is active (player tap/click without moving aim),
   * locks onto the nearest visible enemy in range (preferring line-of-sight targets).
   */
  private resolveCastAngle(b: BrawlerState, input: InputState): number {
    if (!input.autoAim) {
      return input.aimAngle;
    }

    const def = CLASSES[b.classId];
    const searchRange = (def.rangeTiles + 1.5) * TILE_SIZE;
    const isLobber = b.classId === 'hazard' || b.classId === 'glitcher';

    const withLos = isLobber
      ? null
      : this.spatialGrid.findNearestEnemy(
          b.x,
          b.y,
          b.team,
          searchRange,
          true,
          (enemy) => this.map.hasLineOfSight(b.x, b.y, enemy.x, enemy.y)
        );

    const target =
      withLos ??
      this.spatialGrid.findNearestEnemy(b.x, b.y, b.team, searchRange, true);

    if (target) {
      const angle = Math.atan2(target.y - b.y, target.x - b.x);
      b.aimAngle = angle;
      return angle;
    }
    return input.aimAngle;
  }

  private respawnBrawler(b: BrawlerState): void {
    const spawnIdx = this.spawnIndexById.get(b.id) ?? 1;
    const spawns = b.team === 'red' ? RED_SPAWNS : BLUE_SPAWNS;
    const tile = spawns[spawnIdx % spawns.length];
    const sx = tile.x * TILE_SIZE + TILE_SIZE * 0.5;
    const sy = tile.y * TILE_SIZE + TILE_SIZE * 0.5;

    b.x = sx;
    b.y = sy;
    b.prevX = sx;
    b.prevY = sy;
    b.vx = 0;
    b.vy = 0;
    b.aimAngle = b.team === 'blue' ? -Math.PI / 2 : Math.PI / 2;
    b.hp = b.maxHp;
    b.ammo = b.maxAmmo;
    b.reloadTimer = 0;
    b.fireCooldown = 0;
    b.spawnProtectTimer = 5.0;
    b.jesterMode = pickRandomJesterMode();
    b.shieldTimer = 0;
    b.shieldHp = 0;
    b.speedBuffTimer = 0;
    b.invisTimer = 0;
    b.stunTimer = 0;
    b.dashTimer = 0;
    b.attackAnimTimer = 0;
    b.attackAnimAngle = b.aimAngle;
    b.superAnimTimer = 0;
    b.outOfCombatTimer = 0;
    b.isRegenerating = false;
    b.burnTimer = 0;
    b.burnTickTimer = 0;
    b.burnDamagePerTick = 0;
    b.burnSourceId = null;
    b.poisonTimer = 0;
    b.poisonTickTimer = 0;
    b.poisonDamagePerTick = 0;
    b.poisonSourceId = null;
    b.hitFlashTimer = 0;
    b.revealedTimer = 0;
    b.alive = true;
    b.respawnTimer = 0;
    b.coresHeld = 0;
    this.spawnParticles(b.x, b.y, 12, CLASSES[b.classId].colorHex, 'ring', 140, 8, 0.35);
  }

  private updateProjectiles(dt: number): void {
    const active = this.projectilePool.active;
    for (let i = active.length - 1; i >= 0; i--) {
      const p = active[i];
      if (!p.alive) {
        this.cleanupProjectileMeta(p.id);
        this.projectilePool.releaseAt(i);
        continue;
      }

      p.prevX = p.x;
      p.prevY = p.y;
      p.elapsed += dt;

      // Short visual melee sweeps (damage already applied at cast)
      if (
        p.kind === 'melee_cone' ||
        p.kind === 'cleave_arc' ||
        p.kind === 'dagger_slash' ||
        p.kind === 'jester_slash'
      ) {
        const owner = this.brawlerById.get(p.ownerId);
        if (owner && owner.alive) {
          p.x = owner.x;
          p.y = owner.y;
        }
        if (p.elapsed >= p.flightDuration) {
          p.alive = false;
          this.cleanupProjectileMeta(p.id);
          this.projectilePool.releaseAt(i);
        }
        continue;
      }

      // Assassin dash hitbox stays synced with owner during dash
      if (p.kind === 'dagger_dash') {
        const owner = this.brawlerById.get(p.ownerId);
        if (owner && owner.alive) {
          p.x = owner.x;
          p.y = owner.y;
        } else {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
        }
        this.checkDashCrateHits(p);
        this.checkProjectileHits(p, owner);
        if (!p.alive || p.elapsed >= p.flightDuration) {
          p.alive = false;
          this.cleanupProjectileMeta(p.id);
          this.projectilePool.releaseAt(i);
        }
        continue;
      }

      // Advance position
      const stepX = p.vx * dt;
      const stepY = p.vy * dt;
      p.x += stepX;
      p.y += stepY;
      p.traveled += Math.hypot(stepX, stepY);

      const owner = this.brawlerById.get(p.ownerId);

      // Mirror Shot: the card flies out, then returns to its owner and
      // strikes again on the way back.
      if (p.kind === 'mirror_card') {
        const half = p.flightDuration * 0.5;
        if (p.elapsed < half) {
          // Outbound: normal flight.
        } else {
          // Inbound: steer back toward the owner.
          if (owner && owner.alive) {
            const dx = owner.x - p.x;
            const dy = owner.y - p.y;
            const dist = Math.hypot(dx, dy) || 1;
            const speed = p.speed;
            p.vx = (dx / dist) * speed;
            p.vy = (dy / dist) * speed;
            p.angle = Math.atan2(dy, dx);
          }
          // Inbound damage: hit anything the card passes on the way back.
          if (owner) {
            const hitR = p.radius + BRAWLER_RADIUS;
            const near = this.spatialGrid.queryRadius(p.x, p.y, hitR + 6);
            for (const t of near) {
              if (!t.alive || t.team === p.team) continue;
              if (p.hitIds.includes(t.id)) continue;
              if (Math.hypot(t.x - p.x, t.y - p.y) > hitR) continue;
              p.hitIds.push(t.id);
              this.applyDamage(t, Math.round(p.damage * 0.6), owner, false);
              this.spawnParticles(t.x, t.y, 6, p.colorHex, 'spark', 150, 5, 0.22);
            }
          }
          if (owner && Math.hypot(owner.x - p.x, owner.y - p.y) < 22) {
            p.alive = false;
            this.cleanupProjectileMeta(p.id);
            this.projectilePool.releaseAt(i);
            continue;
          }
        }
        if (p.elapsed >= p.flightDuration * 1.8) {
          p.alive = false;
          this.cleanupProjectileMeta(p.id);
          this.projectilePool.releaseAt(i);
          continue;
        }
        continue;
      }

      // Lobbed projectiles detonate upon completing flightDuration
      if (p.lobbed) {
        if (p.elapsed >= p.flightDuration) {
          this.detonateLobbedProjectile(p, owner);
          p.alive = false;
          this.cleanupProjectileMeta(p.id);
          this.projectilePool.releaseAt(i);
        }
        continue;
      }

      // Destructible crate destruction for Laser Pierce
      if (p.destroysCrates) {
        this.destroyCratesInRadius(p.x, p.y, p.radius + 8);
      }

      // Wall/crate collision for non-piercing linear projectiles
      if (!p.pierceWalls) {
        const wallHit = this.map.raycastSegment(
          p.prevX,
          p.prevY,
          p.x,
          p.y,
          false,
          6
        );
        if (wallHit.hit) {
          if (wallHit.tile === 2) {
            let crateDmg = p.damage;
            if (p.falloffExp && p.falloffExp > 0) {
              const ratio = Math.min(1, p.traveled / Math.max(1, p.maxRange));
              const mult = Math.max(
                p.minDamageRatio ?? 0.15,
                Math.exp(-p.falloffExp * ratio)
              );
              crateDmg = Math.round(p.damage * mult);
            }
            this.damageCrateAt(wallHit.col, wallHit.row, crateDmg);
          }
          this.spawnParticles(wallHit.x, wallHit.y, 6, p.colorHex, 'spark', 140, 5, 0.2);
          p.alive = false;
          this.cleanupProjectileMeta(p.id);
          this.projectilePool.releaseAt(i);
          continue;
        }
      }

      // Entity collision along swept segment
      this.checkProjectileHits(p, owner);

      // Out of bounds or max range reached
      if (
        !p.alive ||
        p.traveled >= p.maxRange ||
        p.x < 0 ||
        p.x > WORLD_WIDTH ||
        p.y < 0 ||
        p.y > WORLD_HEIGHT
      ) {
        p.alive = false;
        this.cleanupProjectileMeta(p.id);
        this.projectilePool.releaseAt(i);
      }
    }
  }

  private cleanupProjectileMeta(id: string): void {
    this.superProjectileIds.delete(id);
    this.projectileGroupById.delete(id);
  }

  private checkProjectileHits(
    p: ProjectileState,
    owner: BrawlerState | undefined
  ): void {
    const midX = (p.prevX + p.x) * 0.5;
    const midY = (p.prevY + p.y) * 0.5;
    const halfStep = Math.hypot(p.x - p.prevX, p.y - p.prevY) * 0.5;
    const candidates = this.spatialGrid.queryRadius(
      midX,
      midY,
      halfStep + p.radius + 8
    );

    const isSuper = this.superProjectileIds.has(p.id);

    for (let j = 0; j < candidates.length; j++) {
      const target = candidates[j];
      if (!target.alive) continue;
      if (p.hitIds.includes(target.id)) continue;

      const hitR = p.radius + (target.radius ?? BRAWLER_RADIUS);
      const distSq = distanceToSegmentSq(
        target.x,
        target.y,
        p.prevX,
        p.prevY,
        p.x,
        p.y
      );
      if (distSq > hitR * hitR) continue;

      if (target.team === p.team) {
        // Cyber-Medic bolt heals injured allies (passes through full-HP allies and self)
        if (
          p.kind === 'medic_bolt' &&
          target.id !== p.ownerId &&
          target.hp < target.maxHp
        ) {
          p.hitIds.push(target.id);
          if (owner) {
            this.applyHeal(target, p.healAmount, owner, true);
          }
          this.spawnParticles(target.x, target.y, 7, p.colorHex, 'circle', 100, 6, 0.28);
          this.emitEvent({
            type: 'heal',
            x: target.x,
            y: target.y,
            classId: p.classId,
            team: p.team,
          });
          p.alive = false;
          return;
        }
        continue;
      }

      // Enemy hit
      p.hitIds.push(target.id);
      if (owner) {
        // Grapple Hook: pull the target in and lock them down. A target
        // with an active shield cannot be hooked.
        if (p.kind === 'grapple_hook') {
          if (target.shieldTimer > 0 && target.shieldHp > 0) {
            this.spawnPopup(target.x, target.y, 'HOOKED?', 0, 'shield', '#93c5fd');
            this.spawnParticles(target.x, target.y, 8, '#93c5fd', 'spark', 170, 6, 0.28);
            p.alive = false;
            return;
          }
          const pullDist = Math.hypot(target.x - owner.x, target.y - owner.y);
          this.pullToward(target, owner.x, owner.y, pullDist);
          target.stunTimer = Math.max(target.stunTimer, 0.5);
          target.attackAnimTimer = 0;
          this.spawnPopup(target.x, target.y, 'HOOKED', 0, 'status', '#22e6ff');
          this.spawnParticles(target.x, target.y, 12, '#22e6ff', 'spark', 190, 7, 0.32);
          this.addScreenShake(0.3);
          p.alive = false;
          return;
        }

        let hitDmg = p.damage;
        if (p.falloffExp && p.falloffExp > 0) {
          const ratio = Math.min(1, p.traveled / Math.max(1, p.maxRange));
          const mult = Math.max(
            p.minDamageRatio ?? 0.15,
            Math.exp(-p.falloffExp * ratio)
          );
          hitDmg = Math.round(p.damage * mult);
        }

        const res = this.applyDamage(target, hitDmg, owner, isSuper);
        if (target.alive && !res.killed) {
          if (p.kind === 'dagger_dash') {
            this.applyPoison(target, owner, 95, 3.0);
          } else if (p.kind === 'venom_shuriken') {
            this.applyPoison(target, owner, 110, 3.0);
          } else if (p.kind === 'medic_bolt') {
            this.applyPoison(target, owner, 75, 3.0);
          } else if (p.kind === 'spotter_slug') {
            // Spotter Rounds: split into 3 sub-rounds around the impact.
            this.splitSpotterRounds(p, owner, target);
          } else if (p.kind === 'thermite_charge') {
            this.applyBurn(target, owner, 90, 3.0);
            this.spawnParticles(target.x, target.y, 12, '#facc15', 'circle', 170, 8, 0.35);
          }
        }
      }

      this.spawnParticles(target.x, target.y, 7, p.colorHex, 'spark', 170, 5, 0.22);

      if (!p.pierceTargets) {
        p.alive = false;
        return;
      }
    }
  }

  private detonateLobbedProjectile(
    p: ProjectileState,
    owner: BrawlerState | undefined
  ): void {
    const cx = p.targetX;
    const cy = p.targetY;

    if (p.destroysCrates) {
      this.destroyCratesInRadius(cx, cy, p.aoeRadius);
    } else if (p.damage > 0) {
      this.damageCratesInRadius(cx, cy, p.aoeRadius, p.damage);
    }

    const targets = this.spatialGrid.queryRadius(cx, cy, p.aoeRadius);
    const isSuper = this.superProjectileIds.has(p.id);
    const groupId = this.projectileGroupById.get(p.id);

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (!target.alive || target.team === p.team) continue;

      let dmg = p.damage;
      if (groupId && p.kind === 'cluster_bomblet') {
        const key = `${groupId}:${target.id}`;
        const prev = this.barrageTargetDmg.get(key) ?? 0;
        const remainingCap = Math.max(0, 1250 - prev);
        dmg = Math.min(dmg, remainingCap);
        this.barrageTargetDmg.set(key, prev + dmg);
      }

      if (dmg > 0 && owner) {
        const res = this.applyDamage(target, dmg, owner, isSuper);
        if (
          !res.killed &&
          target.alive &&
          (p.kind === 'lob_bomb' || p.kind === 'cluster_bomblet')
        ) {
          this.applyBurn(target, owner, 90, 3.0);
        }
      }
    }

    if (p.kind === 'shock_mine_throw') {
      this.spawnZone({
        ownerId: p.ownerId,
        team: p.team,
        type: 'shock_mine',
        x: cx,
        y: cy,
        radius: p.aoeRadius,
        duration: 2.5,
        tickInterval: 0.5,
        tickTimer: 0.5,
        damagePerTick: 80,
        slowFactor: 0.35,
        colorHex: p.colorHex,
      });
    }

    // Toxic Flask: the burst leaves a lingering venom pool.
    if (p.kind === 'toxic_flask') {
      this.spawnZone({
        ownerId: p.ownerId,
        team: p.team,
        type: 'gadget_toxic_flask',
        x: cx,
        y: cy,
        radius: 3.5 * TILE_SIZE,
        duration: 5,
        tickInterval: 0.5,
        tickTimer: 0.5,
        slowFactor: 0.75,
        colorHex: p.colorHex,
      });
    }

    // Thermite Charge: a wide burning blast that ignites what it catches.
    if (p.kind === 'thermite_charge') {
      this.spawnZone({
        ownerId: p.ownerId,
        team: p.team,
        type: 'gadget_burn_field',
        x: cx,
        y: cy,
        radius: 3 * TILE_SIZE,
        duration: 2.5,
        tickInterval: 0.5,
        tickTimer: 0.5,
        damagePerTick: 120,
        colorHex: p.colorHex,
      });
    }

    this.spawnParticles(cx, cy, 16, p.colorHex, 'ring', 220, 9, 0.38);
    this.addScreenShake(p.kind === 'cluster_bomblet' ? 0.25 : 0.2);
    this.emitEvent({
      type: 'bomb',
      x: cx,
      y: cy,
      classId: p.classId,
      team: p.team,
    });
  }

  private updateZones(dt: number): void {
    const active = this.zonePool.active;
    for (let i = active.length - 1; i >= 0; i--) {
      const z = active[i];
      z.elapsed += dt;

      const owner = this.brawlerById.get(z.ownerId);

      // Whirlwind follows owner
      if (z.type === 'whirlwind' && owner && owner.alive) {
        z.x = owner.x;
        z.y = owner.y;
      }

      // Gravity Well pulls enemies inward every tick with smooth radial falloff
      if (z.type === 'gravity_well' && z.pullForce > 0) {
        const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
        for (let j = 0; j < affected.length; j++) {
          const target = affected[j];
          if (!target.alive || target.team === z.team) continue;
          if (target.spawnProtectTimer > 0) continue;
          const dx = z.x - target.x;
          const dy = z.y - target.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 6) {
            const radialFactor = 1 - 0.55 * (dist / Math.max(1, z.radius));
            const pullSpeed = z.pullForce * Math.max(0.35, radialFactor);
            const pullStep = Math.min(dist - 4, pullSpeed * dt);
            const nx = target.x + (dx / dist) * pullStep;
            const ny = target.y + (dy / dist) * pullStep;
            const resolved = this.map.resolveCircleMovement(
              nx,
              ny,
              target.radius ?? BRAWLER_RADIUS
            );
            target.x = resolved.x;
            target.y = resolved.y;
          }
        }
      }

      // Periodic damage / heal ticks
      if (z.tickInterval > 0 && (z.damagePerTick > 0 || z.healPerTick > 0)) {
        z.tickTimer -= dt;
        if (z.tickTimer <= 0) {
          z.tickTimer += z.tickInterval;
          const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
          for (let j = 0; j < affected.length; j++) {
            const target = affected[j];
            if (!target.alive) continue;
            if (target.team === z.team && z.healPerTick > 0 && owner) {
              if (target.hp < target.maxHp) {
                this.applyHeal(target, z.healPerTick, owner, false);
              }
            } else if (target.team !== z.team && z.damagePerTick > 0 && owner) {
              this.applyDamage(target, z.damagePerTick, owner, true);
            }
          }
        }
      }

      // ---- Gadget zones ---------------------------------------------------
      switch (z.type) {
        case 'gadget_mine': {
          // Proximity Mine: detonates once when an enemy walks into it.
          if (!z.triggered && owner) {
            const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
            for (let j = 0; j < affected.length; j++) {
              const target = affected[j];
              if (!target.alive || target.team === z.team) continue;
              z.triggered = true;
              this.applyDamage(target, z.damagePerTick, owner, false);
              this.spawnParticles(z.x, z.y, 22, z.colorHex, 'ring', 300, 12, 0.5);
              this.addScreenShake(0.35);
              this.emitEvent({ type: 'gadget', x: z.x, y: z.y, team: z.team });
              break;
            }
          }
          break;
        }
        case 'gadget_burn_field': {
          // Burn Mode: the field burns everything inside. Damage is applied by
          // the generic zone tick above; this adds the burn DoT. The field
          // does not follow the owner, so it outlives the Hazard.
          const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
          for (let j = 0; j < affected.length; j++) {
            const target = affected[j];
            if (!target.alive || target.team === z.team) continue;
            if (owner) {
              this.applyBurn(target, owner, 60, 2.0);
            }
          }
          break;
        }
        case 'gadget_toxic_flask': {
          // Toxic Flask pool: applies poison and slows.
          z.tickTimer -= dt;
          if (z.tickTimer <= 0) {
            z.tickTimer += z.tickInterval;
            const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
            for (let j = 0; j < affected.length; j++) {
              const target = affected[j];
              if (!target.alive || target.team === z.team) continue;
              if (owner) {
                this.applyPoison(target, owner, 80, 1.5);
              }
            }
          }
          break;
        }
        case 'gadget_nano_barrier': {
          // Nano Barrier: grants a shield to allies standing inside.
          const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
          for (let j = 0; j < affected.length; j++) {
            const target = affected[j];
            if (!target.alive || target.team !== z.team) continue;
            if (target.shieldHp < 1200) {
              target.shieldHp = 1200;
              target.shieldTimer = Math.max(target.shieldTimer, 0.5);
            }
          }
          break;
        }
        case 'gadget_firewall': {
          // Firewall: eats enemy projectiles that cross it.
          const projectiles = this.projectilePool.active;
          for (let j = projectiles.length - 1; j >= 0; j--) {
            const proj = projectiles[j];
            if (!proj.alive) continue;
            if (proj.team === z.team) continue;
            if (proj.kind === 'grapple_hook') continue;
            const d = Math.hypot(proj.x - z.x, proj.y - z.y);
            if (d <= z.radius) {
              proj.alive = false;
              this.spawnParticles(proj.x, proj.y, 6, z.colorHex, 'spark', 130, 5, 0.2);
            }
          }
          break;
        }
        default:
          break;
      }

      if (z.elapsed >= z.duration) {
        if (z.type === 'cyber_box' && !z.triggered) {
          z.triggered = true;
          triggerJesterCyberBox(this, z, owner);
        }
        this.zonePool.releaseAt(i);
      }
    }
  }

  private updateCores(dt: number): void {
    if (this.state.config.mode !== 'core_grab') return;

    // Periodic central Energy Core spawn (every 7s)
    this.state.coreSpawnTimer -= dt;
    if (this.state.coreSpawnTimer <= 0) {
      this.state.coreSpawnTimer = CORE_SPAWN_INTERVAL_SEC;
      let centralCount = 0;
      for (let i = 0; i < this.state.cores.length; i++) {
        const c = this.state.cores[i];
        if (c.active && c.origin === 'central') centralCount++;
      }
      if (centralCount < 8) {
        const center = this.map.getCentralCoreWorldPos();
        const angle = Math.random() * Math.PI * 2;
        const speed = 55 + Math.random() * 45;
        this.state.cores.push({
          id: this.nextEntityId('core'),
          x: center.x,
          y: center.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          origin: 'central',
          active: true,
          pickupDelay: 0.25,
          bobPhase: Math.random() * Math.PI * 2,
        });
        this.spawnParticles(center.x, center.y, 8, '#c084fc', 'spark', 110, 5, 0.3);
      }
    }

    // Update core physics & pickup checks
    const pickupRadius = BRAWLER_RADIUS + 18;
    for (let i = this.state.cores.length - 1; i >= 0; i--) {
      const core = this.state.cores[i];
      if (!core.active) {
        this.state.cores.splice(i, 1);
        continue;
      }

      core.bobPhase += dt * 4;
      core.pickupDelay = Math.max(0, core.pickupDelay - dt);

      if (Math.abs(core.vx) > 1 || Math.abs(core.vy) > 1) {
        const resolved = this.map.resolveCircleMovement(
          core.x + core.vx * dt,
          core.y + core.vy * dt,
          10
        );
        core.x = resolved.x;
        core.y = resolved.y;
        core.vx *= 0.88;
        core.vy *= 0.88;
      }

      if (core.pickupDelay > 0) continue;

      const nearby = this.spatialGrid.queryRadius(core.x, core.y, pickupRadius, false);
      let collector: BrawlerState | null = null;
      let bestDistSq = pickupRadius * pickupRadius;
      for (let j = 0; j < nearby.length; j++) {
        const b = nearby[j];
        if (!b.alive) continue;
        const dx = b.x - core.x;
        const dy = b.y - core.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          collector = b;
        }
      }

      if (collector) {
        collector.coresHeld += 1;
        core.active = false;
        this.state.cores.splice(i, 1);
        this.spawnPopup(
          collector.x,
          collector.y - 28,
          '+1 CORE',
          1,
          'core',
          '#c084fc'
        );
        this.spawnParticles(core.x, core.y, 8, '#c084fc', 'circle', 130, 6, 0.28);
        this.emitEvent({
          type: 'corePickup',
          x: collector.x,
          y: collector.y,
          team: collector.team,
        });
      }
    }
  }

  private updateMatchRules(dt: number): void {
    if (this.state.config.mode === 'core_grab') {
      let blueCores = 0;
      let redCores = 0;
      for (let i = 0; i < this.state.brawlers.length; i++) {
        const b = this.state.brawlers[i];
        if (!b.alive) continue;
        if (b.team === 'blue') blueCores += b.coresHeld;
        else redCores += b.coresHeld;
      }
      this.state.blueScore = blueCores;
      this.state.redScore = redCores;

      if (blueCores >= this.state.winCores && blueCores > redCores) {
        if (this.state.blueCountdownTimer <= 0) {
          this.state.blueCountdownTimer = CORE_COUNTDOWN_SEC;
        }
        this.state.redCountdownTimer = 0;
      } else if (redCores >= this.state.winCores && redCores > blueCores) {
        if (this.state.redCountdownTimer <= 0) {
          this.state.redCountdownTimer = CORE_COUNTDOWN_SEC;
        }
        this.state.blueCountdownTimer = 0;
      } else {
        this.state.blueCountdownTimer = 0;
        this.state.redCountdownTimer = 0;
      }

      if (this.state.blueCountdownTimer > 0) {
        const prev = Math.ceil(this.state.blueCountdownTimer);
        this.state.blueCountdownTimer = Math.max(
          0,
          this.state.blueCountdownTimer - dt
        );
        const next = Math.ceil(this.state.blueCountdownTimer);
        if (next !== prev && next > 0 && next <= 5) {
          this.emitEvent({ type: 'countdown', value: next });
        }
        if (this.state.blueCountdownTimer <= 0) {
          this.finishMatch('blue', 'Blue Team held 10+ Energy Cores for 15s');
          return;
        }
      } else if (this.state.redCountdownTimer > 0) {
        const prev = Math.ceil(this.state.redCountdownTimer);
        this.state.redCountdownTimer = Math.max(
          0,
          this.state.redCountdownTimer - dt
        );
        const next = Math.ceil(this.state.redCountdownTimer);
        if (next !== prev && next > 0 && next <= 5) {
          this.emitEvent({ type: 'countdown', value: next });
        }
        if (this.state.redCountdownTimer <= 0) {
          this.finishMatch('red', 'Red Team held 10+ Energy Cores for 15s');
          return;
        }
      }

      if (this.state.matchTimeRemaining <= 0) {
        if (blueCores > redCores) {
          this.finishMatch('blue', 'Highest Energy Cores at Time Limit');
        } else if (redCores > blueCores) {
          this.finishMatch('red', 'Highest Energy Cores at Time Limit');
        } else {
          this.finishMatch('draw', 'Tied Energy Cores at Time Limit');
        }
      }
      return;
    }

    // Bounty mode
    if (this.state.blueScore >= this.state.winBountyScore) {
      this.finishMatch('blue', `Blue Team reached ${this.state.winBountyScore} Bounty`);
      return;
    }
    if (this.state.redScore >= this.state.winBountyScore) {
      this.finishMatch('red', `Red Team reached ${this.state.winBountyScore} Bounty`);
      return;
    }
    if (this.state.matchTimeRemaining <= 0) {
      if (this.state.blueScore > this.state.redScore) {
        this.finishMatch('blue', 'Highest Bounty Score at Time Limit');
      } else if (this.state.redScore > this.state.blueScore) {
        this.finishMatch('red', 'Highest Bounty Score at Time Limit');
      } else {
        this.finishMatch('draw', 'Tied Bounty Score at Time Limit');
      }
    }
  }

  private finishMatch(winner: TeamId | 'draw', reason: string): void {
    this.state.phase = 'gameover';
    this.state.winner = winner;
    this.state.endReason = reason;
    this.emitEvent({
      type: winner === 'blue' ? 'victory' : 'defeat',
      team: winner === 'draw' ? undefined : winner,
    });
  }

  private updatePopups(dt: number): void {
    const active = this.popupPool.active;
    for (let i = active.length - 1; i >= 0; i--) {
      const p = active[i];
      p.elapsed += dt;
      p.y += p.vy * dt;
      p.vy *= 0.94;
      if (p.elapsed >= p.duration) {
        this.popupPool.releaseAt(i);
      }
    }
  }

  private updateParticles(dt: number): void {
    const active = this.particlePool.active;
    for (let i = active.length - 1; i >= 0; i--) {
      const pt = active[i];
      pt.elapsed += dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.92;
      pt.vy *= 0.92;
      pt.rotation += pt.vRot * dt;
      if (pt.elapsed >= pt.duration) {
        this.particlePool.releaseAt(i);
      }
    }
  }

  // --- AbilityContext implementation ---

  public spawnProjectile(
    init: Partial<ProjectileState> & {
      ownerId: string;
      team: TeamId;
      classId: ClassId;
      kind: ProjectileKind;
      x: number;
      y: number;
      angle: number;
      colorHex: string;
    },
    isSuper = false,
    barrageGroupId?: string
  ): ProjectileState {
    const p = this.projectilePool.acquire();
    p.id = this.nextEntityId('proj');
    p.ownerId = init.ownerId;
    p.team = init.team;
    p.classId = init.classId;
    p.kind = init.kind;
    p.x = init.x;
    p.y = init.y;
    p.prevX = init.x;
    p.prevY = init.y;
    p.startX = init.x;
    p.startY = init.y;
    p.targetX = init.targetX ?? init.x;
    p.targetY = init.targetY ?? init.y;
    p.vx = init.vx ?? 0;
    p.vy = init.vy ?? 0;
    p.angle = init.angle;
    p.radius = init.radius ?? 8;
    p.damage = init.damage ?? 0;
    p.healAmount = init.healAmount ?? 0;
    p.speed = init.speed ?? 0;
    p.maxRange = init.maxRange ?? 300;
    p.traveled = 0;
    p.elapsed = 0;
    p.flightDuration = init.flightDuration ?? 0.5;
    p.lobbed = init.lobbed ?? false;
    p.pierceWalls = init.pierceWalls ?? false;
    p.pierceTargets = init.pierceTargets ?? false;
    p.destroysCrates = init.destroysCrates ?? false;
    p.aoeRadius = init.aoeRadius ?? 0;
    p.hitIds.length = 0;
    p.colorHex = init.colorHex;
    p.alive = true;
    p.falloffExp = init.falloffExp;
    p.minDamageRatio = init.minDamageRatio;

    if (isSuper) {
      this.superProjectileIds.add(p.id);
    }
    if (barrageGroupId) {
      this.projectileGroupById.set(p.id, barrageGroupId);
    }
    return p;
  }

  public spawnZone(
    init: Partial<ZoneState> & {
      ownerId: string;
      team: TeamId;
      type: ZoneType;
      x: number;
      y: number;
      radius: number;
      duration: number;
      colorHex: string;
    }
  ): ZoneState {
    const z = this.zonePool.acquire();
    z.id = this.nextEntityId('zone');
    z.ownerId = init.ownerId;
    z.team = init.team;
    z.type = init.type;
    z.x = init.x;
    z.y = init.y;
    z.radius = init.radius;
    z.elapsed = 0;
    z.duration = init.duration;
    z.tickInterval = init.tickInterval ?? 0.5;
    z.tickTimer = init.tickTimer ?? z.tickInterval;
    z.damagePerTick = init.damagePerTick ?? 0;
    z.healPerTick = init.healPerTick ?? 0;
    z.pullForce = init.pullForce ?? 0;
    z.stunDuration = init.stunDuration ?? 0;
    z.slowFactor = init.slowFactor ?? 0;
    z.colorHex = init.colorHex;
    z.triggered = false;
    z.jesterOutcome = init.jesterOutcome;
    z.telegraphLabel = init.telegraphLabel;
    return z;
  }

  public spawnParticles(
    x: number,
    y: number,
    count: number,
    colorHex: string,
    shape: ParticleShape = 'circle',
    speed = 160,
    size = 6,
    duration = 0.32
  ): void {
    for (let i = 0; i < count; i++) {
      const pt = this.particlePool.acquire();
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
      const spd = speed * (0.45 + Math.random() * 0.7);
      pt.id = this.nextEntityId('pt');
      pt.x = x;
      pt.y = y;
      pt.vx = Math.cos(angle) * spd;
      pt.vy = Math.sin(angle) * spd;
      pt.size = size;
      pt.endSize = shape === 'ring' ? size * 3.5 : 0;
      pt.colorHex = colorHex;
      pt.alpha = 1;
      pt.elapsed = 0;
      pt.duration = duration * (0.8 + Math.random() * 0.4);
      pt.shape = shape;
      pt.rotation = angle;
      pt.vRot = (Math.random() - 0.5) * 8;
    }
  }

  public spawnPopup(
    x: number,
    y: number,
    text: string,
    value: number,
    kind: PopupKind,
    colorHex: string
  ): void {
    const pop = this.popupPool.acquire();
    pop.id = this.nextEntityId('pop');
    pop.x = x + (Math.random() - 0.5) * 18;
    pop.y = y - 16;
    pop.vy = -48;
    pop.text = text;
    pop.value = value;
    pop.kind = kind;
    pop.colorHex = colorHex;
    pop.elapsed = 0;
    pop.duration = 0.78;
  }

  public applyDamage(
    target: BrawlerState,
    amount: number,
    attacker: BrawlerState,
    isSuper = false,
    popupColorOverride?: string
  ): { dealt: number; killed: boolean } {
    if (!target.alive || amount <= 0) {
      return { dealt: 0, killed: false };
    }
    if (target.spawnProtectTimer > 0) {
      this.spawnParticles(target.x, target.y, 4, '#67e8f9', 'spark', 95, 4, 0.18);
      return { dealt: 0, killed: false };
    }

    // ---- Red Circuit (Cyber-Medic) ---------------------------------------
    // While the gadget is active, damage the medic deals to an enemy is
    // redirected as healing to her most wounded ally (or the nearest one).
    if (
      attacker.gadgetId === 'medic_redgun' &&
      attacker.gadget.active &&
      target.team !== attacker.team
    ) {
      const beneficiary = this.findRedCircuitTarget(attacker);
      if (beneficiary) {
        this.applyHeal(beneficiary, amount, attacker, false);
        this.spawnPopup(
          beneficiary.x,
          beneficiary.y,
          `+${Math.round(amount)}`,
          amount,
          'heal',
          '#ef4444'
        );
        this.spawnParticles(target.x, target.y, 7, '#ef4444', 'spark', 150, 6, 0.25);
        return { dealt: 0, killed: false };
      }
    }

    let remaining = amount;
    let absorbed = 0;

    // ---- Gadget modifiers on the incoming hit -----------------------------
    // Aegis Bulwark: blocks ALL damage arriving from the shielded direction.
    if (target.gadgetId === 'mech_bulwark' && target.gadget.active) {
      const fromAngle = Math.atan2(attacker.y - target.y, attacker.x - target.x);
      const diff = Math.abs(normalizeAngleDiff(fromAngle, target.gadget.aimAngle));
      if (diff <= Math.PI / 3) {
        this.spawnPopup(target.x, target.y, 'BLOCKED', 0, 'shield', '#93c5fd');
        this.spawnParticles(target.x, target.y, 8, '#93c5fd', 'spark', 150, 6, 0.25);
        return { dealt: 0, killed: false };
      }
    }

    // Damage Bank: 30% damage reduction while banking, and 40% of the
    // premitigated damage is stored for later discharge.
    if (target.gadgetId === 'mech_damagebank' && target.gadget.active) {
      const stored = amount * 0.4;
      target.gadget.charge += stored;
      remaining = amount * 0.7;
    }

    if (target.shieldTimer > 0 && target.shieldHp > 0) {
      absorbed = Math.min(target.shieldHp, remaining);
      target.shieldHp -= absorbed;
      remaining -= absorbed;
      if (target.shieldHp <= 0) {
        target.shieldTimer = 0;
      }
    }

    const hpDamage = Math.min(target.hp, remaining);
    target.hp = Math.max(0, target.hp - hpDamage);
    const totalDealt = Math.round(hpDamage + absorbed);

    target.outOfCombatTimer = 0;
    target.isRegenerating = false;
    target.hitFlashTimer = 0.18;
    target.revealedTimer = Math.max(target.revealedTimer ?? 0, 1.0);
    target.lastDamagedBy = attacker.id;

    attacker.damageDealt = (attacker.damageDealt ?? 0) + totalDealt;

    if (!isSuper && totalDealt > 0) {
      const superCost = CLASSES[attacker.classId].superCostDmg;
      attacker.superCharge = Math.min(1, attacker.superCharge + totalDealt / superCost);
    }

    if (hpDamage > 0) {
      const kind: PopupKind = hpDamage >= 1500 ? 'crit' : 'damage';
      const color =
        popupColorOverride ?? (kind === 'crit' ? '#fde047' : '#ff4d6d');
      this.spawnPopup(target.x, target.y, `-${Math.round(hpDamage)}`, hpDamage, kind, color);
    } else if (absorbed > 0) {
      this.spawnPopup(target.x, target.y, `SHIELD -${Math.round(absorbed)}`, absorbed, 'shield', '#93c5fd');
    }

    this.emitEvent({
      type: 'hit',
      x: target.x,
      y: target.y,
      classId: attacker.classId,
      team: target.team,
      value: totalDealt,
    });

    if (target.hp <= 0) {
      this.handleBrawlerDeath(target, attacker);
      return { dealt: totalDealt, killed: true };
    }

    return { dealt: totalDealt, killed: false };
  }

  private handleBrawlerDeath(
    victim: BrawlerState,
    killer: BrawlerState
  ): void {
    victim.alive = false;
    victim.deaths += 1;
    victim.respawnTimer = RESPAWN_DELAY_SEC;
    victim.dashTimer = 0;
    victim.vx = 0;
    victim.vy = 0;
    victim.stunTimer = 0;
    victim.invisTimer = 0;
    victim.shieldTimer = 0;
    victim.shieldHp = 0;
    victim.speedBuffTimer = 0;
    victim.spawnProtectTimer = 0;
    victim.outOfCombatTimer = 0;
    victim.isRegenerating = false;
    victim.burnTimer = 0;
    victim.burnTickTimer = 0;
    victim.burnDamagePerTick = 0;
    victim.burnSourceId = null;
    victim.poisonTimer = 0;
    victim.poisonTickTimer = 0;
    victim.poisonDamagePerTick = 0;
    victim.poisonSourceId = null;
    victim.visibleToEnemy = false;

    killer.kills += 1;

    if (this.state.config.mode === 'bounty') {
      if (killer.team === 'blue') this.state.blueScore += 1;
      else this.state.redScore += 1;
    }

    // Drop held Energy Cores on death in Core Grab mode
    if (this.state.config.mode === 'core_grab' && victim.coresHeld > 0) {
      const count = victim.coresHeld;
      victim.coresHeld = 0;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
        const speed = 130 + Math.random() * 60;
        this.state.cores.push({
          id: this.nextEntityId('core'),
          x: victim.x,
          y: victim.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          origin: 'drop',
          active: true,
          pickupDelay: 0.45,
          bobPhase: Math.random() * Math.PI * 2,
        });
      }
    }

    const entry: KillFeedEntry = {
      id: this.nextEntityId('kf'),
      killerName: killer.name,
      killerTeam: killer.team,
      killerClass: killer.classId,
      victimName: victim.name,
      victimTeam: victim.team,
      victimClass: victim.classId,
      timestamp: this.state.elapsed,
    };
    this.state.killFeed.unshift(entry);
    if (this.state.killFeed.length > 6) {
      this.state.killFeed.length = 6;
    }

    this.spawnParticles(
      victim.x,
      victim.y,
      20,
      CLASSES[victim.classId].colorHex,
      'spark',
      240,
      9,
      0.45
    );
    this.addScreenShake(0.25);
    this.emitEvent({
      type: 'kill',
      x: victim.x,
      y: victim.y,
      classId: killer.classId,
      team: killer.team,
    });
  }

  public applyHeal(
    target: BrawlerState,
    amount: number,
    healer: BrawlerState,
    chargeSuper = false
  ): number {
    if (!target.alive || amount <= 0) return 0;
    const missing = target.maxHp - target.hp;
    const actual = Math.min(missing, amount);
    if (actual <= 0) return 0;

    target.hp += actual;
    if (chargeSuper) {
      const superCost = CLASSES[healer.classId].superCostDmg;
      healer.superCharge = Math.min(1, healer.superCharge + actual / superCost);
    }

    this.spawnPopup(
      target.x,
      target.y,
      `+${Math.round(actual)}`,
      actual,
      'heal',
      '#22f59a'
    );
    return actual;
  }

  public applyBurn(
    target: BrawlerState,
    source: BrawlerState,
    damagePerTick: number,
    durationSec: number
  ): void {
    if (
      !target.alive ||
      target.spawnProtectTimer > 0 ||
      target.team === source.team ||
      damagePerTick <= 0
    ) {
      return;
    }
    const wasInactive = target.burnTimer <= 0;
    target.burnTimer = Math.max(target.burnTimer, durationSec);
    target.burnDamagePerTick = Math.max(target.burnDamagePerTick, damagePerTick);
    target.burnSourceId = source.id;
    if (wasInactive) {
      target.burnTickTimer = 0.75;
    }
  }

  public applyPoison(
    target: BrawlerState,
    source: BrawlerState,
    damagePerTick: number,
    durationSec: number
  ): void {
    if (
      !target.alive ||
      target.spawnProtectTimer > 0 ||
      target.team === source.team ||
      damagePerTick <= 0
    ) {
      return;
    }
    const wasInactive = target.poisonTimer <= 0;
    target.poisonTimer = Math.max(target.poisonTimer, durationSec);
    target.poisonDamagePerTick = Math.max(
      target.poisonDamagePerTick,
      damagePerTick
    );
    target.poisonSourceId = source.id;
    if (wasInactive) {
      target.poisonTickTimer = 0.75;
    }
  }

  private updateStatusAndRegen(dt: number): void {
    const brawlers = this.state.brawlers;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive) continue;

      // Burn DoT ticks (every 0.75s)
      if (b.burnTimer > 0) {
        b.burnTimer -= dt;
        b.burnTickTimer -= dt;
        if (b.burnTickTimer <= 0.0001) {
          b.burnTickTimer += 0.75;
          const src =
            (b.burnSourceId ? this.brawlerById.get(b.burnSourceId) : undefined) ??
            b;
          this.applyDamage(b, b.burnDamagePerTick, src, false, '#fb923c');
          this.spawnParticles(b.x, b.y, 6, '#fb923c', 'spark', 95, 5, 0.28);
        }
        if (b.burnTimer <= 0.0001) {
          b.burnTimer = 0;
          b.burnTickTimer = 0;
          b.burnDamagePerTick = 0;
          b.burnSourceId = null;
        }
      }

      if (!b.alive) continue;

      // Poison DoT ticks (every 0.75s)
      if (b.poisonTimer > 0) {
        b.poisonTimer -= dt;
        b.poisonTickTimer -= dt;
        if (b.poisonTickTimer <= 0.0001) {
          b.poisonTickTimer += 0.75;
          const src =
            (b.poisonSourceId
              ? this.brawlerById.get(b.poisonSourceId)
              : undefined) ?? b;
          this.applyDamage(b, b.poisonDamagePerTick, src, false, '#4ade80');
          this.spawnParticles(b.x, b.y, 6, '#4ade80', 'circle', 85, 5, 0.28);
        }
        if (b.poisonTimer <= 0.0001) {
          b.poisonTimer = 0;
          b.poisonTickTimer = 0;
          b.poisonDamagePerTick = 0;
          b.poisonSourceId = null;
        }
      }

      if (!b.alive) continue;

      // 5-second Out-of-Combat Regeneration (13% maxHp per second)
      const prevOoc = b.outOfCombatTimer;
      b.outOfCombatTimer += dt;
      if (b.outOfCombatTimer >= 5.0 && b.hp < b.maxHp) {
        b.isRegenerating = true;
        if (
          prevOoc < 5.0 ||
          Math.floor(b.outOfCombatTimer) > Math.floor(prevOoc)
        ) {
          const healAmt = Math.round(b.maxHp * 0.13);
          this.applyHeal(b, healAmt, b, false);
          this.spawnParticles(b.x, b.y, 5, '#22f59a', 'circle', 60, 4, 0.35);
        }
        if (b.hp >= b.maxHp) {
          b.isRegenerating = false;
        }
      } else {
        b.isRegenerating = false;
      }
    }
  }

  /**
   * Spotter Rounds: the slug splits into three sub-rounds that fan out from
   * the impact point. Each sub-round deals damage and leaves a short slow.
   */
  private splitSpotterRounds(
    p: ProjectileState,
    owner: BrawlerState,
    impact: BrawlerState
  ): void {
    const spread = Math.PI / 7;
    for (let i = -1; i <= 1; i++) {
      const angle = p.angle + i * spread;
      this.spawnProjectile({
        ownerId: owner.id,
        team: owner.team,
        classId: owner.classId,
        kind: 'spotter_slug',
        x: impact.x,
        y: impact.y,
        vx: Math.cos(angle) * 620,
        vy: Math.sin(angle) * 620,
        angle,
        radius: 12,
        damage: Math.round(p.damage * 0.4),
        speed: 620,
        maxRange: 4.5 * TILE_SIZE,
        flightDuration: (4.5 * TILE_SIZE) / 620,
        colorHex: p.colorHex,
      });
    }
    // Short slow field at the impact point.
    this.spawnZone({
      ownerId: owner.id,
      team: owner.team,
      type: 'gadget_toxic_flask',
      x: impact.x,
      y: impact.y,
      radius: 1.6 * TILE_SIZE,
      duration: 1.5,
      tickInterval: 0.3,
      slowFactor: 0.7,
      colorHex: p.colorHex,
    });
    this.spawnParticles(impact.x, impact.y, 10, p.colorHex, 'spark', 180, 6, 0.28);
  }

  /**
   * Picks who receives the Red Circuit healing: the most wounded ally that
   * is still alive, preferring nearby ones. Falls back to the medic herself.
   */
  private findRedCircuitTarget(attacker: BrawlerState): BrawlerState | null {
    let best: BrawlerState | null = null;
    let bestRatio = Infinity;
    let nearest: BrawlerState | null = null;
    let nearestDist = Infinity;

    const candidates = this.spatialGrid.queryRadius(
      attacker.x,
      attacker.y,
      8 * TILE_SIZE
    );
    for (const ally of candidates) {
      if (!ally.alive || ally.team !== attacker.team) continue;
      const dist = Math.hypot(ally.x - attacker.x, ally.y - attacker.y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = ally;
      }
      const ratio = ally.hp / Math.max(1, ally.maxHp);
      if (ratio < bestRatio) {
        bestRatio = ratio;
        best = ally;
      }
    }

    if (best) return best;
    return nearest ?? attacker;
  }

  /**
   * Drags a target toward a point, ignoring walls (gadgets that shove or
   * hook are meant to move bodies through geometry).
   */
  public pullToward(
    target: BrawlerState,
    targetX: number,
    targetY: number,
    distancePx: number
  ): void {
    if (!target.alive || target.spawnProtectTimer > 0) return;
    const dx = targetX - target.x;
    const dy = targetY - target.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return;
    const step = Math.min(dist, distancePx);
    target.x += (dx / dist) * step;
    target.y += (dy / dist) * step;
  }

  public applyKnockback(
    target: BrawlerState,
    fromX: number,
    fromY: number,
    distancePx: number
  ): void {
    if (!target.alive || target.spawnProtectTimer > 0) return;
    const dx = target.x - fromX;
    const dy = target.y - fromY;
    const dist = Math.hypot(dx, dy);
    const nx = dist > 1e-3 ? dx / dist : 0;
    const ny = dist > 1e-3 ? dy / dist : 1;

    // Step knockback cleanly through MapEngine so targets cannot be pushed through walls
    const steps = 4;
    const stepDist = distancePx / steps;
    for (let s = 0; s < steps; s++) {
      const resolved = this.map.resolveCircleMovement(
        target.x + nx * stepDist,
        target.y + ny * stepDist,
        target.radius ?? BRAWLER_RADIUS
      );
      target.x = resolved.x;
      target.y = resolved.y;
    }
  }

  private updateCrateRespawns(dt: number): void {
    const list = this.state.crateRespawns;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      entry.remaining -= dt;
      if (entry.remaining <= 0) {
        if (this.map.isTileOccupiedByBrawler(entry.col, entry.row, this.state.brawlers)) {
          entry.remaining = 0.15;
          continue;
        }
        if (this.map.restoreCrate(entry.col, entry.row)) {
          const cx = entry.col * TILE_SIZE + TILE_SIZE * 0.5;
          const cy = entry.row * TILE_SIZE + TILE_SIZE * 0.5;
          this.spawnParticles(cx, cy, 10, '#fbbf24', 'ring', 120, 7, 0.3);
          this.emitEvent({ type: 'crate_respawn', x: cx, y: cy });
        }
        list.splice(i, 1);
      }
    }
  }

  private checkDashCrateHits(p: ProjectileState): void {
    const isSuper = this.superProjectileIds.has(p.id);
    const hitRadius = p.radius + 10;
    if (isSuper) {
      this.destroyCratesInRadius(p.x, p.y, hitRadius);
      return;
    }

    const minCol = Math.max(0, Math.floor((p.x - hitRadius) / TILE_SIZE));
    const maxCol = Math.min(GRID_WIDTH - 1, Math.floor((p.x + hitRadius) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((p.y - hitRadius) / TILE_SIZE));
    const maxRow = Math.min(GRID_HEIGHT - 1, Math.floor((p.y + hitRadius) / TILE_SIZE));
    const rSq = hitRadius * hitRadius;

    for (let r = minRow; r <= maxRow; r++) {
      const tileTop = r * TILE_SIZE;
      const tileBottom = tileTop + TILE_SIZE;
      for (let c = minCol; c <= maxCol; c++) {
        if (this.map.grid[r][c] !== 2) continue;
        const tileLeft = c * TILE_SIZE;
        const tileRight = tileLeft + TILE_SIZE;
        const cx = Math.max(tileLeft, Math.min(p.x, tileRight));
        const cy = Math.max(tileTop, Math.min(p.y, tileBottom));
        const dx = p.x - cx;
        const dy = p.y - cy;
        if (dx * dx + dy * dy <= rSq) {
          const key = `crate_${c}_${r}`;
          if (p.hitIds.includes(key)) continue;
          p.hitIds.push(key);
          this.damageCrateAt(c, r, p.damage);
        }
      }
    }
  }

  private damageCrateAt(col: number, row: number, damage: number): void {
    const cx = col * TILE_SIZE + TILE_SIZE * 0.5;
    const cy = row * TILE_SIZE + TILE_SIZE * 0.5;
    if (this.map.damageCrate(col, row, damage)) {
      this.spawnParticles(cx, cy, 10, '#fbbf24', 'square', 170, 8, 0.35);
      this.emitEvent({ type: 'crateBreak', x: cx, y: cy });
    } else if (this.map.grid[row]?.[col] === 2) {
      this.spawnParticles(cx, cy, 4, '#fbbf24', 'spark', 110, 4, 0.2);
    }
  }

  public damageCratesInRadius(
    x: number,
    y: number,
    radiusPx: number,
    damage: number
  ): void {
    const destroyed = this.map.damageCratesInRadius(x, y, radiusPx, damage);
    for (let i = 0; i < destroyed.length; i++) {
      const pos = destroyed[i];
      this.spawnParticles(pos.x, pos.y, 10, '#fbbf24', 'square', 170, 8, 0.35);
      this.emitEvent({ type: 'crateBreak', x: pos.x, y: pos.y });
    }
  }

  public damageCratesInCone(
    x: number,
    y: number,
    angle: number,
    rangePx: number,
    halfConeRad: number,
    damage: number
  ): void {
    const destroyed = this.map.damageCratesInCone(
      x,
      y,
      angle,
      rangePx,
      halfConeRad,
      damage
    );
    for (let i = 0; i < destroyed.length; i++) {
      const pos = destroyed[i];
      this.spawnParticles(pos.x, pos.y, 10, '#fbbf24', 'square', 170, 8, 0.35);
      this.emitEvent({ type: 'crateBreak', x: pos.x, y: pos.y });
    }
  }

  public destroyCratesInRadius(x: number, y: number, radiusPx: number): void {
    const destroyed = this.map.destroyCratesInRadius(x, y, radiusPx);
    for (let i = 0; i < destroyed.length; i++) {
      const pos = destroyed[i];
      this.spawnParticles(pos.x, pos.y, 10, '#fbbf24', 'square', 170, 8, 0.35);
      this.emitEvent({ type: 'crateBreak', x: pos.x, y: pos.y });
    }
  }

  public emitEvent(event: SimulationEvent): void {
    this.events.push(event);
  }

  public addScreenShake(amount: number): void {
    this.state.screenShake = Math.min(1.0, this.state.screenShake + amount);
  }

  public getSnapshot(): SimulationSnapshot {
    this.syncSnapshot();
    return this.snapshot;
  }

  private buildSnapshotRef(): SimulationSnapshot {
    const player = this.brawlerById.get('player') ?? null;
    return {
      phase: this.state.phase,
      elapsed: this.state.elapsed,
      countdownTimer: this.state.countdownTimer,
      matchTimeRemaining: this.state.matchTimeRemaining,
      blueScore: this.state.blueScore,
      redScore: this.state.redScore,
      blueCountdownTimer: this.state.blueCountdownTimer,
      redCountdownTimer: this.state.redCountdownTimer,
      winner: this.state.winner,
      endReason: this.state.endReason,
      player,
      brawlers: this.state.brawlers,
      projectiles: this.state.projectiles,
      zones: this.state.zones,
      cores: this.state.cores,
      popups: this.state.popups,
      particles: this.state.particles,
      killFeed: this.state.killFeed,
      grid: this.state.grid,
      crateRespawns: this.state.crateRespawns,
      screenShake: this.state.screenShake,
    };
  }

  private syncSnapshot(): void {
    const s = this.snapshot;
    s.phase = this.state.phase;
    s.elapsed = this.state.elapsed;
    s.countdownTimer = this.state.countdownTimer;
    s.matchTimeRemaining = this.state.matchTimeRemaining;
    s.blueScore = this.state.blueScore;
    s.redScore = this.state.redScore;
    s.blueCountdownTimer = this.state.blueCountdownTimer;
    s.redCountdownTimer = this.state.redCountdownTimer;
    s.winner = this.state.winner;
    s.endReason = this.state.endReason;
    s.player = this.brawlerById.get('player') ?? null;
    s.brawlers = this.state.brawlers;
    s.projectiles = this.state.projectiles;
    s.zones = this.state.zones;
    s.cores = this.state.cores;
    s.popups = this.state.popups;
    s.particles = this.state.particles;
    s.killFeed = this.state.killFeed;
    s.grid = this.state.grid;
    s.crateRespawns = this.state.crateRespawns;
    s.screenShake = this.state.screenShake;
  }
}
