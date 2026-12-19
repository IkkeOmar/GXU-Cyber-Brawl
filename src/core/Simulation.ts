import {
  CLASS_ORDER,
  CLASSES,
  HORDE_AUGMENT_ORDER,
  HORDE_AUGMENTS,
} from '../data/classes';
import { GADGETS, GADGETS_BY_CLASS } from '../data/gadgets';
import {
  BLUE_SPAWNS,
  CENTRAL_CORE_TILE,
  GRID_HEIGHT,
  GRID_WIDTH,
  MAPS,
  RED_SPAWNS,
  TILE_SIZE,
  tileToWorldCenter,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from '../data/maps';
import {
  type AbilityContext,
  executeAutoAttack,
  executeSuperAbility,
  triggerJesterCyberBox,
} from '../entities/ClassAbilities';
import { executeGadget, hasActiveShield } from '../entities/GadgetAbilities';
import {
  type BotCallout,
  type BrawlerMatchStats,
  type BrawlerState,
  type BreachPointState,
  type ClassId,
  type ControlZoneState,
  type CrateRespawnEntry,
  type DamagePopup,
  type GadgetId,
  type HordeAugmentId,
  type HordeState,
  type InputState,
  type ISimulationEngine,
  type JesterMode,
  type JumpPadState,
  type KillFeedEntry,
  type MatchConfig,
  type MatchState,
  type OutbreakRoundType,
  type OutbreakState,
  type OutbreakStationKind,
  type OutbreakStationState,
  type OverchargeNodeState,
  type ParticleShape,
  type ParticleState,
  type PopupKind,
  type ProjectileKind,
  type ProjectileState,
  type RigModId,
  type SimulationEvent,
  type SimulationSnapshot,
  type SupplyDropKind,
  type SupplyDropState,
  type SurgeKind,
  type TeamId,
  type TeamSize,
  type ZombieArchetype,
  type ZoneState,
  type ZoneType,
  isPveMode,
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
const CORE_SPAWN_INTERVAL_EARLY = 6.5;
const CORE_SPAWN_INTERVAL_MID = 5.2;
const CORE_SPAWN_INTERVAL_LATE = 4.2;
const CORE_WIN_COUNT = 10;
const CORE_COUNTDOWN_SEC = 15.0;
const RESPAWN_DELAY_SEC = 4.0;
const RESPAWN_DELAY_BOUNTY = 3.0;
const RESPAWN_DELAY_HORDE = 7.0;
const MATCH_DURATION_CORE_GRAB = 150;
const MATCH_DURATION_BOUNTY = 120;
const MATCH_DURATION_CONTROL = 150;
const MATCH_DURATION_HORDE = 300;
const INPUT_BUFFER_SEC = 0.14;
const SPAWN_SHIELD_SEC = 2.0;
const OVERCHARGE_DURATION_SEC = 8.0;
const OVERCHARGE_DMG_MULT = 1.2;
const OVERCHARGE_SPEED_MULT = 1.15;
const OVERCHARGE_RELOAD_MULT = 1.25;
const ASSIST_WINDOW_SEC = 6.0;
const MULTIKILL_WINDOW_SEC = 4.5;
const CONTROL_OVERTIME_MAX_SEC = 25.0;
const HORDE_MAX_WAVES = 5;
const HORDE_INTERMISSION_SEC = 3.5;
const HORDE_AUGMENT_DRAFT_SEC = 6.5;

const HORDE_STAGE_TITLES: readonly string[] = [
  'STAGE 1/5 — BREACH CONTAINMENT',
  'STAGE 2/5 — OVERDRIVE SWARM',
  'STAGE 3/5 — APEX MECH INTERCEPT',
  'STAGE 4/5 — TOXIC BARRAGE',
  'STAGE 5/5 — EXTRACTION: OMEGA ABOMINATION',
];

// ---------------------------------------------------------------------------
// Dead Circuit ('outbreak') — round-based PvE survival. Numbers follow
// docs/UPGRADE_PLAN.md "Dead Circuit rules (authoritative numbers)".
// ---------------------------------------------------------------------------
const OUTBREAK_INTERMISSION_SEC = 9;
/** Safety cap so an endless run always terminates (survival mode has no clock). */
const OUTBREAK_MATCH_TIME_SEC = 3600;
const OUTBREAK_START_SALVAGE = 500;
const OUTBREAK_HIT_SALVAGE = 10;
const OUTBREAK_KILL_SALVAGE = 50;
const OUTBREAK_BRUTE_SALVAGE = 100;
const OUTBREAK_BOSS_SALVAGE = 250;
const OUTBREAK_BREACH_PLANKS = 6;
const OUTBREAK_BREACH_MIN = 4;
const OUTBREAK_BREACH_MAX = 6;
const OUTBREAK_BREACH_MIN_SPACING_TILES = 6;
const OUTBREAK_TEAR_SEC = 1.6;
const OUTBREAK_REPAIR_SEC = 0.6;
const OUTBREAK_REPAIR_COST = 20;
const OUTBREAK_REPAIR_RANGE_TILES = 1.6;
const OUTBREAK_STATION_RANGE_TILES = 1.5;
const OUTBREAK_STATION_HOLD_SEC = 0.45;
const OUTBREAK_STATION_COOLDOWN_SEC = 30;
const OUTBREAK_REVIVE_RANGE_TILES = 1.5;
const OUTBREAK_REVIVE_SEC = 2.5;
const OUTBREAK_REVIVE_HP_FRACTION = 0.4;
const OUTBREAK_BLEEDOUT_SEC = 30;
const OUTBREAK_SECOND_WIND_SEC = 1.0;
const OUTBREAK_SECOND_WIND_HP_FRACTION = 0.4;
const OUTBREAK_RETURN_HP_FRACTION = 0.5;
const OUTBREAK_SURGE_EVERY_KILLS = 35;
const OUTBREAK_SURGE_PITY_KILLS = 60;
const OUTBREAK_DOUBLE_SALVAGE_SEC = 20;
const OUTBREAK_OVERCLOCK_SEC = 15;
const OUTBREAK_DROP_TTL_SEC = 25;
const OUTBREAK_MAX_DROPS = 4;
const OUTBREAK_BREACH_SPAWN_SEC = 0.45;
const OUTBREAK_BOSS_SPAWN_SEC = 0.8;
const OUTBREAK_MAX_RIG_MODS = 2;
const OUTBREAK_CACHE_COST_STEP = 250;
const OUTBREAK_CACHE_COST_CAP = 1750;
const OUTBREAK_FRENZY_HP_MULT = 0.45;
const OUTBREAK_FRENZY_SPEED_MULT = 1.45;
/** Solo / duo / trio round-budget scale. */
const OUTBREAK_TEAM_SCALE: readonly number[] = [0.6, 0.8, 1.0];
const OUTBREAK_SURGE_KINDS: readonly SurgeKind[] = [
  'full_charge',
  'double_salvage',
  'emp',
  'overclock',
];
const JESTER_MODES: readonly JesterMode[] = ['shotgun', 'gun', 'slash'];

/** Average player move speed across the eight classes, in px/s. */
const ZOMBIE_REF_SPEED = 182;
/** Zombie shamble speed as a fraction of an average player. Research target: 60–75%. */
const ZOMBIE_SPEED_RATIO: Record<ZombieArchetype, number> = {
  runner: 0.68,
  spitter: 0.55,
  brute: 0.5,
  boss: 0.58,
};
/** Multiplier during the short lunge burst that follows the 0.6–0.8 s tell. */
const ZOMBIE_LUNGE_SPEED_MULT = 1.75;

interface OutbreakStationDef {
  kind: OutbreakStationKind;
  label: string;
  detail: string;
  baseCost: number;
}

const OUTBREAK_STATION_DEFS: readonly OutbreakStationDef[] = [
  { kind: 'blind_cache', label: 'BLIND CACHE', detail: 'Random Cyber-Augment', baseCost: 950 },
  { kind: 'rig_plating', label: 'RIG: PLATING', detail: '+35% max HP, full heal', baseCost: 2500 },
  { kind: 'rig_coil', label: 'RIG: OVERCLOCK COIL', detail: '-30% reload, +20% fire rate', baseCost: 3000 },
  { kind: 'rig_secondwind', label: 'RIG: SECOND WIND', detail: 'One self-revive', baseCost: 2000 },
  { kind: 'charge', label: 'CHARGE STATION', detail: 'Super, gadget and ammo ready', baseCost: 400 },
  { kind: 'stim', label: 'STIM', detail: 'Heal 50% max HP', baseCost: 300 },
];

const RIG_MOD_BY_STATION: Partial<Record<OutbreakStationKind, RigModId>> = {
  rig_plating: 'plating',
  rig_coil: 'coil',
  rig_secondwind: 'secondwind',
};

/** Round N spawns clamp(round((6 + 2.2N + 0.12N^2) * teamScale), 6, 60) zombies. */
function outbreakRoundBudget(round: number, teamSize: TeamSize): number {
  const scale = OUTBREAK_TEAM_SCALE[Math.max(0, Math.min(2, teamSize - 1))];
  const raw = (6 + 2.2 * round + 0.12 * round * round) * scale;
  return Math.max(6, Math.min(60, Math.round(raw)));
}

/** Max zombies alive at once = min(10 + N, 24). */
function outbreakMaxAlive(round: number): number {
  return Math.min(10 + round, 24);
}

/**
 * Zombie HP multiplier: min(6, 1 + 0.18(N-1)) up to round 10, then +8% per round.
 * The 6x ceiling is kept for the post-round-10 ramp too, otherwise the curve
 * grows without bound (2.62 * 1.08^30 = 26x at round 40).
 */
function outbreakHpMultiplier(round: number): number {
  if (round <= 10) return Math.min(6, 1 + 0.18 * (round - 1));
  const atTen = Math.min(6, 1 + 0.18 * 9);
  return Math.min(6, atTen * Math.pow(1.08, round - 10));
}

function outbreakRoundType(round: number): OutbreakRoundType {
  if (round % 10 === 0) return 'boss';
  if (round % 5 === 0) return 'frenzy';
  return 'normal';
}

const HASH_F64 = new Float64Array(1);
const HASH_BYTES = new Uint8Array(HASH_F64.buffer);

/** FNV-1a over the 8 raw bytes of a double — exact, so equal states hash equal. */
function fnvMixNumber(hash: number, value: number): number {
  HASH_F64[0] = value;
  let h = hash;
  for (let i = 0; i < 8; i++) {
    h ^= HASH_BYTES[i];
    h = Math.imul(h, 0x01000193);
  }
  return h;
}

function phaseIndex(phase: MatchState['phase']): number {
  return phase === 'lobby' ? 0 : phase === 'countdown' ? 1 : phase === 'playing' ? 2 : 3;
}

interface InputBufferEntry {
  attackTimer: number;
  superTimer: number;
  flashTimer: number;
  gadgetTimer: number;
  aimAngle: number;
  aimX: number;
  aimY: number;
  autoAim: boolean;
}

function countAugment(b: BrawlerState, id: HordeAugmentId): number {
  const augs = b.hordeAugments;
  let n = 0;
  for (let i = 0; i < augs.length; i++) {
    if (augs[i] === id) n++;
  }
  return n;
}

function createInputBuffer(): InputBufferEntry {
  return {
    attackTimer: 0,
    superTimer: 0,
    flashTimer: 0,
    gadgetTimer: 0,
    aimAngle: 0,
    aimX: 0,
    aimY: 0,
    autoAim: false,
  };
}

function resetInputBuffer(buf: InputBufferEntry): void {
  buf.attackTimer = 0;
  buf.superTimer = 0;
  buf.flashTimer = 0;
  buf.gadgetTimer = 0;
  buf.aimAngle = 0;
  buf.aimX = 0;
  buf.aimY = 0;
  buf.autoAim = false;
}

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
  interactPressed: false,
  interactJustPressed: false,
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
  private readonly inputBuffers = new Map<string, InputBufferEntry>();
  private readonly recentDamagers = new Map<string, Map<string, number>>();
  private botInputs: Map<string, InputState> = new Map();
  /** The player's input for the current step (gadget firing needs it). */
  private pendingPlayerInput: InputState = NEUTRAL_INPUT;
  private idSeq = 1;
  private tickParity = false;
  private hitStopCooldown = 0;
  private controlOvertimeTimer = 0;
  private controlLastOwner: TeamId | null = null;
  private controlBlueMilestone = 0;
  private controlRedMilestone = 0;
  private hordeSpawnQueue: ZombieArchetype[] = [];
  private hordeSpawnTimer = 0;
  private coreHyperSurgeEmitted = false;
  private bossSlamTimer = 4.2;
  private mechBastionTimer = 6.0;
  private applyingThornsOrArc = false;
  private snapshot: SimulationSnapshot;

  /** mulberry32 state; reseeded from MatchConfig.seed on every startMatch(). */
  private rngState: number = (Date.now() ^ 0x9e3779b9) >>> 0;
  /**
   * The single source of randomness for the simulation (mulberry32, 32-bit state).
   * Bots must take their randomness from here too, so a seed + input log replays identically.
   */
  public readonly rng: () => number = () => {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  private finalKillEmitted = false;
  private readonly calloutRing: BotCallout[] = [];
  /** Per-breach spawn queues (parallel to state.outbreak.breaches). */
  private outbreakBreachQueues: ZombieArchetype[][] = [];
  /** Per-brawler hold-to-buy / hold-to-repair progress. */
  private readonly outbreakHold = new Map<string, { targetId: string; progress: number }>();
  private readonly secondWindTimers = new Map<string, number>();
  private readonly frenzyZombieIds = new Set<string>();
  private suppressSurgeCount = false;
  private outbreakRoundActive = false;
  private killThisStep = false;
  private lastKillX = 0;
  private lastKillY = 0;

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
      winBountyScore: 25,
      mapId: 'cavern',
      grid: this.map.grid,
      crateHp: this.map.crateHp,
      crateRespawns: [],
      coreSpawnTimer: CORE_SPAWN_INTERVAL_EARLY,
      brawlers: [],
      projectiles: this.projectilePool.active,
      zones: this.zonePool.active,
      cores: [],
      jumpPads: [],
      overchargeNodes: [],
      controlZone: null,
      horde: null,
      outbreak: null,
      pendingCallouts: [],
      popups: this.popupPool.active,
      particles: this.particlePool.active,
      killFeed: [],
      winner: null,
      endReason: '',
      screenShake: 0,
      hitStopTimer: 0,
      mvpId: null,
      matchStats: [],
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
      const total = 5 + this.rng() * 5;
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

  public get zones(): readonly ZoneState[] {
    return this.zonePool.active;
  }

  public get isHordeMode(): boolean {
    return this.state.config.mode === 'horde';
  }

  /** True for both co-op PvE modes (Cyber Horde mission + Dead Circuit survival). */
  public get isPve(): boolean {
    return isPveMode(this.state.config.mode);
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
    // Ability code outside src/core still calls Math.random(); route it through the
    // seeded generator for the duration of the call so replays stay deterministic.
    const originalRandom = Math.random;
    Math.random = this.rng;
    try {
      this.startMatchInternal(config);
    } finally {
      Math.random = originalRandom;
    }
  }

  private startMatchInternal(config: MatchConfig): void {
    this.seedRng(config.seed);
    this.idSeq = 1;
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
    this.inputBuffers.clear();
    this.recentDamagers.clear();
    this.botInputs = new Map();
    this.events.length = 0;
    this.tickParity = false;
    this.hitStopCooldown = 0;
    this.controlOvertimeTimer = 0;
    this.controlLastOwner = null;
    this.controlBlueMilestone = 0;
    this.controlRedMilestone = 0;
    this.hordeSpawnQueue.length = 0;
    this.hordeSpawnTimer = 0;
    this.coreHyperSurgeEmitted = false;
    this.bossSlamTimer = 4.2;
    this.mechBastionTimer = 6.0;
    this.applyingThornsOrArc = false;
    this.finalKillEmitted = false;
    this.calloutRing.length = 0;
    this.outbreakBreachQueues = [];
    this.outbreakHold.clear();
    this.secondWindTimers.clear();
    this.frenzyZombieIds.clear();
    this.suppressSurgeCount = false;
    this.outbreakRoundActive = false;
    this.killThisStep = false;

    this.state.phase = 'countdown';
    this.state.elapsed = 0;
    this.state.countdownTimer = 3.0;
    this.state.matchTimeRemaining =
      config.mode === 'core_grab'
        ? MATCH_DURATION_CORE_GRAB
        : config.mode === 'bounty'
          ? MATCH_DURATION_BOUNTY
          : config.mode === 'control'
            ? MATCH_DURATION_CONTROL
            : config.mode === 'outbreak'
              ? OUTBREAK_MATCH_TIME_SEC
              : MATCH_DURATION_HORDE;
    this.state.blueScore = 0;
    this.state.redScore = 0;
    this.state.blueCountdownTimer = 0;
    this.state.redCountdownTimer = 0;
    this.state.winCores = CORE_WIN_COUNT;
    this.state.winBountyScore =
      config.teamSize === 1 ? 12 : config.teamSize === 2 ? 20 : 25;
    this.state.coreSpawnTimer = 1.5;
    this.state.brawlers = [];
    this.state.cores = [];
    this.state.jumpPads = [];
    this.state.overchargeNodes = [];
    this.state.controlZone = null;
    this.state.horde = null;
    this.state.outbreak = null;
    this.state.pendingCallouts = [];
    this.state.killFeed = [];
    this.state.crateRespawns = [];
    this.state.winner = null;
    this.state.endReason = '';
    this.state.screenShake = 0;
    this.state.hitStopTimer = 0;
    this.state.mvpId = null;
    this.state.matchStats = [];

    this.initMapMechanics(config);
    this.spawnTeams(config);
    this.initMatchStats();
    if (config.mode === 'horde') {
      this.initHordeMode(config);
    } else if (config.mode === 'outbreak') {
      this.initOutbreakMode(config);
    }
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
    this.inputBuffers.clear();
    this.recentDamagers.clear();
    this.hordeSpawnQueue.length = 0;
    this.state.brawlers = [];
    this.state.cores = [];
    this.state.jumpPads = [];
    this.state.overchargeNodes = [];
    this.state.controlZone = null;
    this.state.horde = null;
    this.state.outbreak = null;
    this.state.pendingCallouts = [];
    this.calloutRing.length = 0;
    this.outbreakBreachQueues = [];
    this.outbreakHold.clear();
    this.secondWindTimers.clear();
    this.frenzyZombieIds.clear();
    this.state.killFeed = [];
    this.state.crateRespawns = [];
    this.state.phase = 'lobby';
    this.state.winner = null;
    this.state.endReason = '';
    this.state.screenShake = 0;
    this.state.hitStopTimer = 0;
    this.state.mvpId = null;
    this.state.matchStats = [];
    this.syncSnapshot();
  }

  private initMapMechanics(config: MatchConfig): void {
    const mapDef = MAPS[config.mapId];

    // Jump Pads
    const padDefs = mapDef.jumpPads ?? [];
    for (let i = 0; i < padDefs.length; i++) {
      const def = padDefs[i];
      const from = tileToWorldCenter(def.tile.x, def.tile.y);
      const to = tileToWorldCenter(def.targetTile.x, def.targetTile.y);
      const pad: JumpPadState = {
        id: def.id,
        x: from.x,
        y: from.y,
        targetX: to.x,
        targetY: to.y,
        radius: 0.72 * TILE_SIZE,
        airDuration: def.airDuration ?? 0.56,
        cooldown: 0,
        maxCooldown: def.cooldownSec ?? 4.0,
        angle: Math.atan2(to.y - from.y, to.x - from.x),
        triggerPulse: 0,
      };
      this.state.jumpPads.push(pad);
    }

    // Overcharge Nodes
    const nodeDefs = mapDef.overchargeNodes ?? [];
    for (let i = 0; i < nodeDefs.length; i++) {
      const def = nodeDefs[i];
      const pos = tileToWorldCenter(def.tile.x, def.tile.y);
      const respawnDuration = def.respawnSec ?? 25.0;
      const node: OverchargeNodeState = {
        id: def.id,
        x: pos.x,
        y: pos.y,
        radius: 0.76 * TILE_SIZE,
        active: false,
        respawnTimer: def.initialDelaySec ?? 15.0,
        respawnDuration,
        pulsePhase: i * 1.3,
      };
      this.state.overchargeNodes.push(node);
    }

    // Control Zone (KOTH mode, with safe fallback to central core position)
    if (config.mode === 'control') {
      const czDef = mapDef.controlZone;
      const center = czDef
        ? tileToWorldCenter(czDef.centerTile.x, czDef.centerTile.y)
        : this.map.getCentralCoreWorldPos();
      const radius = (czDef?.radiusTiles ?? 3.2) * TILE_SIZE;
      const cz: ControlZoneState = {
        x: center.x,
        y: center.y,
        radius,
        blueProgress: 0,
        redProgress: 0,
        controllingTeam: null,
        contested: false,
        overtime: false,
        blueCount: 0,
        redCount: 0,
      };
      this.state.controlZone = cz;
    }
  }

  private initMatchStats(): void {
    this.state.matchStats.length = 0;
    for (let i = 0; i < this.state.brawlers.length; i++) {
      const b = this.state.brawlers[i];
      if (b.isZombie) continue;
      const stat: BrawlerMatchStats = {
        id: b.id,
        name: b.name,
        team: b.team,
        classId: b.classId,
        gadgetId: b.gadgetId,
        isPlayer: b.isPlayer,
        kills: 0,
        deaths: 0,
        assists: 0,
        damageDealt: 0,
        healingDone: 0,
        objectiveScore: 0,
        mvpScore: 0,
        isMvp: false,
      };
      this.state.matchStats.push(stat);
    }
  }

  private refreshMatchStats(): void {
    const stats = this.state.matchStats;
    const winner = this.state.winner;
    let bestScore = -Infinity;
    let bestIdx = -1;

    for (let i = 0; i < stats.length; i++) {
      const st = stats[i];
      const b = this.brawlerById.get(st.id);
      if (!b) continue;
      st.kills = b.kills;
      st.deaths = b.deaths;
      st.assists = b.assists;
      st.damageDealt = Math.round(b.damageDealt);
      st.healingDone = Math.round(b.healingDone);
      st.objectiveScore = Math.round(b.objectiveScore);
      const teamBonus = winner && winner !== 'draw' && b.team === winner ? 100 : 0;
      st.mvpScore = Math.round(
        st.kills * 120 +
          st.assists * 50 -
          st.deaths * 30 +
          st.damageDealt * 0.025 +
          st.healingDone * 0.03 +
          st.objectiveScore * 2.0 +
          teamBonus
      );
      st.isMvp = false;
      if (st.mvpScore > bestScore) {
        bestScore = st.mvpScore;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      stats[bestIdx].isMvp = true;
      this.state.mvpId = stats[bestIdx].id;
    } else {
      this.state.mvpId = null;
    }
  }

  private seedRng(seed: number | undefined): void {
    const base = Number.isFinite(seed) ? Math.floor(seed as number) : Date.now();
    this.rngState = (Math.imul(base | 0, 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
  }

  private initHordeMode(config: MatchConfig): void {
    const endless = Boolean(config.hordeEndless);
    const horde: HordeState = {
      wave: 1,
      maxWaves: HORDE_MAX_WAVES,
      zombiesRemaining: 0,
      totalWaveZombies: 0,
      intermissionTimer: 0,
      bossActive: false,
      bossName: '',
      bossHp: 0,
      bossMaxHp: 0,
      bossEnraged: false,
      score: 0,
      supplyDrops: [],
      stageTitle: HORDE_STAGE_TITLES[0],
      sectorProgress: 0,
      augmentDraftActive: false,
      augmentChoices: [],
      augmentTimer: 0,
      selectedAugments: [],
      endless,
    };
    this.state.horde = horde;
    this.state.redScore = 1;
    if (config.teamSize === 1) {
      for (let i = 0; i < this.state.brawlers.length; i++) {
        const b = this.state.brawlers[i];
        if (b.team === 'blue' && !b.isZombie) {
          b.phoenixCharges = 1;
        }
      }
    }
    this.prepareHordeWave(1, config);
  }

  public selectHordeAugment(id: HordeAugmentId): boolean {
    const horde = this.state.horde;
    if (!horde || this.state.config.mode !== 'horde' || !horde.augmentDraftActive) {
      return false;
    }
    if (!horde.augmentChoices.includes(id)) {
      return false;
    }
    horde.augmentDraftActive = false;
    horde.augmentTimer = 0;
    horde.augmentChoices = [];
    horde.selectedAugments.push(id);

    const def = HORDE_AUGMENTS[id];
    const brawlers = this.state.brawlers;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (b.team !== 'blue' || b.isZombie) continue;
      this.applyAugmentToBrawler(b, id);
    }

    const player = this.brawlerById.get('player');
    this.emitEvent({
      type: 'augmentPick',
      x: player?.x,
      y: player?.y,
      team: 'blue',
      label: def.name,
      brawlerId: player?.id,
    });
    return true;
  }

  /** Applies one stackable PvE Cyber-Augment to a single brawler (Horde draft + Dead Circuit Blind Cache). */
  private applyAugmentToBrawler(b: BrawlerState, id: HordeAugmentId): void {
    const def = HORDE_AUGMENTS[id];
    b.hordeAugments.push(id);
    if (id === 'aegis') {
      b.maxHp += 900;
      if (b.alive && !b.downed) {
        b.hp = Math.min(b.maxHp, b.hp + 900);
        b.shieldHp = Math.max(b.shieldHp, 600);
        b.shieldTimer = Math.max(b.shieldTimer, 8.0);
      }
    }
    if (b.alive && !b.downed) {
      this.spawnPopup(b.x, b.y - 32, def.name.toUpperCase(), 0, 'status', def.colorHex);
      this.spawnParticles(b.x, b.y, 16, def.colorHex, 'ring', 200, 10, 0.42);
    }
  }

  private prepareHordeWave(wave: number, config: MatchConfig): void {
    const horde = this.state.horde;
    if (!horde) return;

    this.hordeSpawnQueue.length = 0;
    const teamScale =
      config.teamSize === 1 ? 0.52 : config.teamSize === 2 ? 0.78 : 1.0;

    let runners = 0;
    let spitters = 0;
    let brutes = 0;
    let hasBoss = false;

    if (wave <= 5) {
      switch (wave) {
        case 1:
          runners = Math.max(2, Math.round(4 * teamScale));
          spitters = Math.max(1, Math.round(2 * teamScale));
          break;
        case 2:
          runners = Math.max(2, Math.round(5 * teamScale));
          spitters = Math.max(1, Math.round(3 * teamScale));
          brutes = 1;
          break;
        case 3:
          runners = Math.max(2, Math.round(5 * teamScale));
          spitters = Math.max(1, Math.round(3 * teamScale));
          brutes = config.difficulty === 'hard' && config.teamSize >= 2 ? 2 : 1;
          hasBoss = true;
          break;
        case 4:
          runners = Math.max(3, Math.round(6 * teamScale));
          spitters = Math.max(2, Math.round(4 * teamScale));
          brutes = Math.max(1, Math.round((config.difficulty === 'hard' ? 3 : 2) * teamScale));
          break;
        default:
          runners = Math.max(3, Math.round(6 * teamScale));
          spitters = Math.max(2, Math.round(4 * teamScale));
          brutes = Math.max(1, Math.round((config.difficulty === 'hard' ? 3 : 2) * teamScale));
          hasBoss = true;
          break;
      }
    } else {
      // Endless Overdrive Wave 6+
      const extra = wave - 5;
      const isBossWave = wave % 3 === 0;
      runners = Math.min(12, Math.max(3, Math.round((6 + extra * 0.7) * teamScale)));
      spitters = Math.min(8, Math.max(2, Math.round((4 + extra * 0.45) * teamScale)));
      brutes = Math.min(5, Math.max(1, Math.round((2 + Math.floor(extra / 2)) * teamScale)));
      hasBoss = isBossWave;
    }

    // Interleave archetypes so waves feel dynamic
    const maxLen = Math.max(runners, spitters, brutes);
    for (let i = 0; i < maxLen; i++) {
      if (i < runners) this.hordeSpawnQueue.push('runner');
      if (i < spitters) this.hordeSpawnQueue.push('spitter');
      if (i < brutes) this.hordeSpawnQueue.push('brute');
    }
    if (hasBoss) {
      this.hordeSpawnQueue.push('boss');
    }

    horde.wave = wave;
    horde.maxWaves = horde.endless ? Math.max(HORDE_MAX_WAVES, wave) : HORDE_MAX_WAVES;
    if (wave <= HORDE_STAGE_TITLES.length) {
      horde.stageTitle = HORDE_STAGE_TITLES[wave - 1];
    } else {
      horde.stageTitle =
        wave % 3 === 0
          ? `ENDLESS WAVE ${wave} — APEX BOSS OVERDRIVE`
          : `ENDLESS WAVE ${wave} — OVERDRIVE SWARM`;
    }
    horde.totalWaveZombies = this.hordeSpawnQueue.length;
    horde.zombiesRemaining = this.hordeSpawnQueue.length;
    horde.intermissionTimer = 0;
    horde.bossActive = false;
    horde.bossName = '';
    horde.bossHp = 0;
    horde.bossMaxHp = 0;
    horde.bossEnraged = false;
    this.state.redScore = wave;
    this.hordeSpawnTimer = 0.35;
    this.bossSlamTimer = 3.8;

    // Spawn the opening wave pack immediately so the arena has live zombies at wave start
    const initialPack = Math.min(this.hordeSpawnQueue.length, 3 + config.teamSize * 2);
    for (let i = 0; i < initialPack; i++) {
      const nextArch = this.hordeSpawnQueue.shift()!;
      this.spawnZombie(nextArch, wave);
    }
  }

  private spawnZombie(archetype: ZombieArchetype, wave: number): void {
    const config = this.state.config;
    const diffScale =
      config.difficulty === 'easy'
        ? 0.78
        : config.difficulty === 'hard'
          ? 1.56
          : 1.22;
    const hpTeamScale =
      config.teamSize === 1 ? 0.52 : config.teamSize === 2 ? 0.74 : 1.0;
    const waveScale = Math.min(3.5, 1 + (wave - 1) * 0.15);

    const spawnIdx = Math.floor(this.rng() * RED_SPAWNS.length);
    const tile = RED_SPAWNS[spawnIdx];
    const jitterX = (this.rng() - 0.5) * 28;
    const jitterY = this.rng() * 20;
    const sx = Math.max(TILE_SIZE, Math.min(WORLD_WIDTH - TILE_SIZE, tile.x * TILE_SIZE + TILE_SIZE * 0.5 + jitterX));
    const sy = Math.max(TILE_SIZE, Math.min(WORLD_HEIGHT - TILE_SIZE, tile.y * TILE_SIZE + TILE_SIZE * 0.5 + jitterY));

    let classId: ClassId = 'assassin';
    let gadgetId: GadgetId = 'assassin_dashfrenzy';
    let name = 'CYBER-RUNNER';
    let hp = Math.round(1100 * hpTeamScale * diffScale * waveScale);
    let radius = BRAWLER_RADIUS * 0.9;

    if (archetype === 'spitter') {
      classId = 'medic';
      gadgetId = 'medic_redgun';
      name = 'TOXIC SPITTER';
      hp = Math.round(1300 * hpTeamScale * diffScale * waveScale);
      radius = BRAWLER_RADIUS;
    } else if (archetype === 'brute') {
      classId = 'mech';
      gadgetId = 'mech_taunt';
      name = 'CORRUPTED BRUTE';
      hp = Math.round(2750 * hpTeamScale * diffScale * waveScale);
      radius = BRAWLER_RADIUS * 1.08;
    } else if (archetype === 'boss') {
      classId = 'mech';
      gadgetId = 'mech_taunt';
      name =
        wave > HORDE_MAX_WAVES
          ? `OVERDRIVE TITAN MK-${wave}`
          : wave >= HORDE_MAX_WAVES
            ? 'OMEGA ABOMINATION'
            : 'APEX CORRUPTED MECH';
      const baseBossHp = wave > HORDE_MAX_WAVES ? 8400 : wave >= HORDE_MAX_WAVES ? 7600 : 5400;
      const bossWaveScale = wave > HORDE_MAX_WAVES ? Math.min(2.4, 1 + (wave - 5) * 0.14) : 1.0;
      hp = Math.round(baseBossHp * hpTeamScale * diffScale * bossWaveScale);
      // Keep physics collision diameter (<48px tile) passable through corridors while rendered at 1.55x scale
      radius = BRAWLER_RADIUS * 1.14;
    }

    const z = this.createZombieBrawler(archetype, name, classId, gadgetId, sx, sy, hp, radius);
    this.spawnIndexById.set(z.id, spawnIdx);

    if (archetype === 'boss' && this.state.horde) {
      this.state.horde.bossActive = true;
      this.state.horde.bossName = name;
      this.state.horde.bossHp = hp;
      this.state.horde.bossMaxHp = hp;
      this.addScreenShake(0.45);
      this.emitEvent({
        type: 'bossSpawn',
        x: sx,
        y: sy,
        classId: 'mech',
        team: 'red',
        label: name,
        brawlerId: z.id,
      });
    }
  }

  /** Shared Cyber-Zombie construction used by Cyber Horde waves and Dead Circuit breach spawns. */
  private createZombieBrawler(
    archetype: ZombieArchetype,
    name: string,
    classId: ClassId,
    gadgetId: GadgetId,
    x: number,
    y: number,
    hp: number,
    radius: number
  ): BrawlerState {
    const id = this.nextEntityId(`zombie_${archetype}`);
    const z = this.createBrawler(id, name, 'red', classId, false, x, y, Math.PI / 2, gadgetId);
    z.hp = hp;
    z.maxHp = hp;
    z.radius = radius;
    z.isZombie = true;
    z.zombieArchetype = archetype;
    z.spawnShieldTimer = 0.8;
    z.spawnProtectTimer = 0.8;
    // Prevent zombie gadgets from confusing AI or bursting unfairly except boss/brute
    z.gadget.cooldown = archetype === 'boss' ? 4 : archetype === 'brute' ? 6 : 999;

    this.state.brawlers.push(z);
    this.brawlerById.set(id, z);
    this.inputBuffers.set(id, createInputBuffer());
    this.recentDamagers.set(id, new Map());

    this.spawnParticles(
      x,
      y,
      archetype === 'boss' ? 28 : 10,
      '#22f59a',
      'ring',
      180,
      archetype === 'boss' ? 14 : 7,
      0.4
    );
    return z;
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
      this.inputBuffers.set(blueId, createInputBuffer());
      this.recentDamagers.set(blueId, new Map());

      // In PvE modes, Red enemies are spawned by wave/round logic instead of normal brawlers.
      if (isPveMode(config.mode)) continue;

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
      this.inputBuffers.set(redId, createInputBuffer());
      this.recentDamagers.set(redId, new Map());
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
        return src[Math.floor(this.rng() * src.length)];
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
        CLASS_ORDER[Math.floor(this.rng() * CLASS_ORDER.length)];
      result.push(randomId);
    }
    return result;
  }

  /** Bots pick a random gadget from their class's three options. */
  private pickBotGadget(classId: ClassId): GadgetId {
    const options = GADGETS_BY_CLASS[classId];
    return options[Math.floor(this.rng() * options.length)];
  }

  private pickJesterMode(): JesterMode {
    return JESTER_MODES[Math.floor(this.rng() * JESTER_MODES.length)];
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
      assists: 0,
      damageDealt: 0,
      healingDone: 0,
      objectiveScore: 0,
      killStreak: 0,
      multiKillCount: 0,
      multiKillTimer: 0,
      bountyValue: 2,
      isZombie: false,
      zombieArchetype: null,
      hordeAugments: [],
      phoenixCharges: 0,
      jesterCycle: 0,
      jesterMode: this.pickJesterMode(),
      jesterBoxState: {
        active: false,
        outcome: null,
        telegraph: '',
        telegraphTimer: 0,
        x,
        y,
      },
      jesterBoxTelegraph: '',
      spawnProtectTimer: SPAWN_SHIELD_SEC,
      spawnShieldTimer: SPAWN_SHIELD_SEC,
      overchargeTimer: 0,
      jumpAirTimer: 0,
      jumpDuration: 0,
      jumpStartX: x,
      jumpStartY: y,
      jumpTargetX: x,
      jumpTargetY: y,
      visibleToEnemy: true,
      inBush: false,
      attackAnimAngle: aimAngle,
      attackAnimTimer: 0,
      hitFlashTimer: 0,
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
      revealedTimer: 0,
      lastDamagedBy: null,
      downed: false,
      bleedoutTimer: 0,
      reviveProgress: 0,
      reviveTargetId: null,
      rigMods: [],
      secondWindCharges: 0,
    };
  }

  public step(
    dt: number,
    playerInput: InputState,
    botInputs?: Map<string, InputState>
  ): SimulationEvent[] {
    // Ability code outside src/core still calls Math.random(); route it through the
    // seeded generator for the duration of the step so replays stay deterministic.
    const originalRandom = Math.random;
    Math.random = this.rng;
    try {
      return this.stepInternal(dt, playerInput, botInputs);
    } finally {
      Math.random = originalRandom;
    }
  }

  private stepInternal(
    dt: number,
    playerInput: InputState,
    botInputs?: Map<string, InputState>
  ): SimulationEvent[] {
    this.events.length = 0;
    this.killThisStep = false;
    this.drainCallouts();
    if (botInputs) {
      this.botInputs = botInputs;
    }

    const stepDt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 1 / 30)) : FIXED_DT;
    this.pendingPlayerInput = playerInput;
    if (this.state.phase === 'lobby' || this.state.phase === 'gameover') {
      this.updatePopups(stepDt);
      this.updateParticles(stepDt);
      this.state.screenShake = Math.max(0, this.state.screenShake - stepDt * 2.5);
      this.state.hitStopTimer = 0;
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
        if (this.state.config.mode === 'horde' && this.state.horde) {
          this.emitEvent({
            type: 'waveStart',
            value: this.state.horde.wave,
            label: `WAVE ${this.state.horde.wave}`,
          });
        } else if (this.state.config.mode === 'outbreak' && this.state.outbreak) {
          this.emitEvent({
            type: 'roundStart',
            value: this.state.outbreak.round,
            label: this.state.outbreak.roundTitle,
          });
          if (this.state.outbreak.roundType !== 'normal') {
            this.emitEvent({
              type: 'specialRound',
              value: this.state.outbreak.round,
              label: this.state.outbreak.roundTitle,
            });
          }
        }
      }
      this.syncSnapshot();
      return this.events;
    }

    // ALWAYS capture input edges into per-brawler buffers (even during hit-stop!)
    // so rapid clicks/taps are never dropped.
    this.captureInputBuffers(playerInput, stepDt, this.state.hitStopTimer > 0);

    // Micro hit-stop: freeze combat physics briefly for heavy impact feel without dropping inputs.
    if (this.state.hitStopTimer > 0) {
      this.state.hitStopTimer = Math.max(0, this.state.hitStopTimer - stepDt);
      this.updatePopups(stepDt * 0.25);
      this.updateParticles(stepDt * 0.25);
      // Still evaluate immediate win/wipe conditions so game-ending kills finish without delay
      this.updateMatchRules(0);
      this.syncSnapshot();
      return this.events;
    }

    if (this.hitStopCooldown > 0) {
      this.hitStopCooldown = Math.max(0, this.hitStopCooldown - stepDt);
    }

    // Active 'playing' phase
    this.state.matchTimeRemaining = Math.max(
      0,
      this.state.matchTimeRemaining - stepDt
    );

    // Rebuild spatial grid before processing actions
    this.spatialGrid.rebuild(this.state.brawlers);

    // Alternate iteration order each tick to eliminate Blue vs Red first-mover asymmetry
    this.tickParity = !this.tickParity;
    const count = this.state.brawlers.length;
    if (this.tickParity) {
      for (let i = 0; i < count; i++) {
        const b = this.state.brawlers[i];
        const input = b.isPlayer
          ? playerInput
          : this.botInputs.get(b.id) ?? NEUTRAL_INPUT;
        this.updateBrawler(b, input, stepDt);
      }
    } else {
      for (let i = count - 1; i >= 0; i--) {
        const b = this.state.brawlers[i];
        const input = b.isPlayer
          ? playerInput
          : this.botInputs.get(b.id) ?? NEUTRAL_INPUT;
        this.updateBrawler(b, input, stepDt);
      }
    }

    // Gadget cooldowns / active effects
    this.updateGadgets(stepDt);

    // Re-sync spatial grid after brawler movement before projectiles, pads & stealth
    this.spatialGrid.rebuild(this.state.brawlers);

    // Arena mechanics: Jump Pads & Overcharge Nodes
    this.updateJumpPads(stepDt);
    this.updateOverchargeNodes(stepDt);

    // Update projectiles, zones, cores, control zone, horde waves, crate respawns, status DoTs & regen
    this.updateProjectiles(stepDt);
    this.updateZones(stepDt);
    this.updateCores(stepDt);
    this.updateControlZone(stepDt);
    this.updateHorde(stepDt);
    this.updateOutbreak(stepDt);
    this.updateCrateRespawns(stepDt);
    this.updateStatusAndRegen(stepDt);
    this.updatePopups(stepDt);
    this.updateParticles(stepDt);

    // Update stealth visibility
    this.map.updateStealth(this.state.brawlers, this.spatialGrid);

    // Update game mode scoring & win conditions
    this.updateMatchRules(stepDt);
    this.refreshMatchStats();

    this.syncSnapshot();
    return this.events;
  }

  private captureInputBuffers(
    playerInput: InputState,
    dt: number,
    inHitStop: boolean
  ): void {
    const brawlers = this.state.brawlers;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      let buf = this.inputBuffers.get(b.id);
      if (!buf) {
        buf = createInputBuffer();
        this.inputBuffers.set(b.id, buf);
      }
      if (!b.alive || b.downed) {
        resetInputBuffer(buf);
        continue;
      }

      if (!inHitStop) {
        if (buf.attackTimer > 0) buf.attackTimer = Math.max(0, buf.attackTimer - dt);
        if (buf.superTimer > 0) buf.superTimer = Math.max(0, buf.superTimer - dt);
        if (buf.flashTimer > 0) buf.flashTimer = Math.max(0, buf.flashTimer - dt);
        if (buf.gadgetTimer > 0) buf.gadgetTimer = Math.max(0, buf.gadgetTimer - dt);
      }

      const input = b.isPlayer
        ? playerInput
        : this.botInputs.get(b.id) ?? NEUTRAL_INPUT;

      const anyEdge =
        input.attackJustPressed ||
        input.superJustPressed ||
        input.flashJustPressed ||
        input.gadgetJustPressed;

      if (anyEdge) {
        buf.aimAngle = Number.isFinite(input.aimAngle) ? input.aimAngle : b.aimAngle;
        buf.aimX = Number.isFinite(input.aimX) ? input.aimX : 0;
        buf.aimY = Number.isFinite(input.aimY) ? input.aimY : 0;
        buf.autoAim = input.autoAim;
        if (input.attackJustPressed) buf.attackTimer = INPUT_BUFFER_SEC;
        if (input.superJustPressed) buf.superTimer = INPUT_BUFFER_SEC;
        if (input.flashJustPressed) buf.flashTimer = INPUT_BUFFER_SEC;
        if (input.gadgetJustPressed) buf.gadgetTimer = INPUT_BUFFER_SEC;
      }
    }
  }

  /**
   * Ticks gadget cooldowns and active effects for every brawler, and fires
   * the gadget when the player (or a bot) requests it (with input buffering).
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
            // Auto-discharge any remaining banked damage on expiry so players/bots never lose it.
            if (b.alive && g.charge > 0) {
              const stored = Math.round(Math.min(3500, g.charge));
              const angle = Number.isFinite(b.aimAngle) ? b.aimAngle : 0;
              this.spawnProjectile({
                ownerId: b.id,
                team: b.team,
                classId: b.classId,
                kind: 'damage_bank_bolt',
                x: b.x + Math.cos(angle) * 20,
                y: b.y + Math.sin(angle) * 20,
                vx: Math.cos(angle) * 900,
                vy: Math.sin(angle) * 900,
                angle,
                radius: 20,
                damage: Math.max(300, stored),
                speed: 900,
                maxRange: 9 * TILE_SIZE,
                flightDuration: (9 * TILE_SIZE) / 900,
                colorHex: GADGETS.mech_damagebank.colorHex,
              });
              this.spawnPopup(b.x, b.y, `RELEASE ${stored}`, stored, 'status', GADGETS.mech_damagebank.colorHex);
            }
            g.charge = 0;
            g.cooldown = GADGETS.mech_damagebank.cooldownSec;
          }
          if (b.gadgetId === 'jester_twinchaos') {
            g.charges = 0;
          }
        }
      }

      // Sniper mines recharge one at a time (15s per mine); planting delay uses g.cooldown (3s).
      if (b.gadgetId === 'hunter_mines') {
        if (g.charges < 3) {
          if (g.chargeRegen <= 0) {
            g.chargeRegen = 15;
          } else {
            g.chargeRegen = Math.max(0, g.chargeRegen - dt);
            if (g.chargeRegen === 0) {
              g.charges += 1;
              g.chargeRegen = g.charges < 3 ? 15 : 0;
            }
          }
        } else {
          g.chargeRegen = 0;
        }
      }

      // Aegis Bulwark regenerates 680 HP/s while the shield is up.
      if (b.gadgetId === 'mech_bulwark' && g.active && b.alive) {
        g.charge2 += 680 * dt;
        if (g.charge2 >= 1) {
          const whole = Math.floor(g.charge2);
          g.charge2 -= whole;
          this.applyHeal(b, whole, b, false);
        }
      }

      // Fire the gadget when requested (live or buffered).
      const buf = this.inputBuffers.get(b.id);
      const input = b.isPlayer
        ? this.pendingPlayerInput
        : this.botInputs.get(b.id);
      const wantsGadget =
        (input !== undefined && input.gadgetJustPressed) ||
        (buf !== undefined && buf.gadgetTimer > 0);
      if (!wantsGadget || !input) continue;
      if (!b.alive || b.downed || b.reviveTargetId !== null) continue;
      if (b.stunTimer > 0 || b.jumpAirTimer > 0) continue;

      const angle = this.resolveCastAngle(b, input);
      if (executeGadget(this, b, input, angle)) {
        if (buf) buf.gadgetTimer = 0;
        if (isPveMode(this.state.config.mode)) {
          const kin = countAugment(b, 'kinetics');
          if (kin > 0 && b.gadget.cooldown > 1.0) {
            b.gadget.cooldown *= Math.pow(0.75, kin);
          }
        }
        // Firing an offensive/active gadget breaks Spawn Shield early
        if (b.spawnShieldTimer > 0) {
          b.spawnShieldTimer = 0;
          b.spawnProtectTimer = 0;
        }
      }
    }
  }

  private moveWithWallSlide(
    b: BrawlerState,
    dx: number,
    dy: number,
    radius: number
  ): void {
    const targetX = b.x + dx;
    const targetY = b.y + dy;
    const direct = this.map.resolveCircleMovement(targetX, targetY, radius);
    const desiredDist = Math.hypot(dx, dy);
    const movedDist = Math.hypot(direct.x - b.x, direct.y - b.y);

    if (desiredDist < 0.05 || movedDist >= desiredDist * 0.6) {
      b.x = direct.x;
      b.y = direct.y;
      return;
    }

    // Smooth wall-sliding: resolve axes sequentially and assist gently around tile corners
    const xFirst = this.map.resolveCircleMovement(b.x + dx, b.y, radius);
    const xy = this.map.resolveCircleMovement(xFirst.x, xFirst.y + dy, radius);
    const xyMoved = Math.hypot(xy.x - b.x, xy.y - b.y);

    const yFirst = this.map.resolveCircleMovement(b.x, b.y + dy, radius);
    const yx = this.map.resolveCircleMovement(yFirst.x + dx, yFirst.y, radius);
    const yxMoved = Math.hypot(yx.x - b.x, yx.y - b.y);

    if (xyMoved >= yxMoved && xyMoved > movedDist) {
      b.x = xy.x;
      b.y = xy.y;
    } else if (yxMoved > movedDist) {
      b.x = yx.x;
      b.y = yx.y;
    } else {
      b.x = direct.x;
      b.y = direct.y;
    }
  }

  private updateBrawler(
    b: BrawlerState,
    input: InputState,
    dt: number
  ): void {
    if (!b.alive) {
      if (b.isZombie) return;
      // Dead Circuit: a bled-out brawler stays out until the next round starts.
      if (this.state.config.mode === 'outbreak') return;
      let reviveTick = dt;
      // Medic Nanite Uplink halves mid-wave revive time while an alive Blue Medic stands
      if (this.state.config.mode === 'horde') {
        for (let i = 0; i < this.state.brawlers.length; i++) {
          const ally = this.state.brawlers[i];
          if (ally.alive && ally.team === 'blue' && ally.classId === 'medic') {
            reviveTick = dt * 2.0;
            break;
          }
        }
      }
      b.respawnTimer -= reviveTick;
      if (b.respawnTimer <= 0) {
        this.respawnBrawler(b);
      }
      return;
    }

    if (b.downed) {
      // Downed brawlers cannot move or act; bleed-out and revives tick in updateOutbreak().
      b.vx = 0;
      b.vy = 0;
      b.dashTimer = 0;
      b.visibleToEnemy = false;
      return;
    }

    const def = CLASSES[b.classId];
    const radius = b.radius ?? BRAWLER_RADIUS;
    const buf = this.inputBuffers.get(b.id);
    const reviving = b.reviveTargetId !== null;

    // Tick status & helper timers
    b.flashCooldown = Math.max(0, b.flashCooldown - dt);
    b.fireCooldown = Math.max(0, b.fireCooldown - dt);
    const nextShield = Math.max(0, Math.min(b.spawnShieldTimer, b.spawnProtectTimer) - dt);
    b.spawnShieldTimer = nextShield;
    b.spawnProtectTimer = nextShield;
    b.overchargeTimer = Math.max(0, b.overchargeTimer - dt);
    b.shieldTimer = Math.max(0, b.shieldTimer - dt);
    if (b.shieldTimer <= 0) b.shieldHp = 0;
    b.speedBuffTimer = Math.max(0, b.speedBuffTimer - dt);
    b.invisTimer = Math.max(0, b.invisTimer - dt);
    b.stunTimer = Math.max(0, b.stunTimer - dt);
    b.attackAnimTimer = Math.max(0, b.attackAnimTimer - dt);
    b.superAnimTimer = Math.max(0, b.superAnimTimer - dt);
    b.hitFlashTimer = Math.max(0, b.hitFlashTimer - dt);
    b.revealedTimer = Math.max(0, (b.revealedTimer ?? 0) - dt);
    if (b.multiKillTimer > 0) {
      b.multiKillTimer = Math.max(0, b.multiKillTimer - dt);
      if (b.multiKillTimer === 0) {
        b.multiKillCount = 0;
      }
    }
    if (b.jesterBoxState.active) {
      b.jesterBoxState.telegraphTimer = Math.max(
        0,
        b.jesterBoxState.telegraphTimer - dt
      );
    }

    // Ammo reload (Overcharge +25%, Adrenaline +25%, Horde Rapid augment +22%/stack)
    let reloadMult = 1.0;
    if (b.overchargeTimer > 0) reloadMult *= OVERCHARGE_RELOAD_MULT;
    if (b.gadgetId === 'brawler_adrenaline' && b.gadget.active) reloadMult *= 1.25;
    if (isPveMode(this.state.config.mode) && !b.isZombie) {
      const rapid = countAugment(b, 'rapid');
      if (rapid > 0) reloadMult *= 1 + 0.22 * rapid;
    }
    // Dead Circuit Rig Mod: Overclock Coil (-30% reload time).
    if (b.rigMods.includes('coil')) reloadMult *= 1 / 0.7;
    if (b.ammo < b.maxAmmo) {
      b.ammo = Math.min(b.maxAmmo, b.ammo + (dt * reloadMult) / def.reloadSec);
      const frac = b.ammo - Math.floor(b.ammo);
      b.reloadTimer = b.ammo < b.maxAmmo ? ((1 - frac) * def.reloadSec) / reloadMult : 0;
    } else {
      b.reloadTimer = 0;
    }

    // Jump Pad parabolic airborne arc (flies over walls, invulnerable to ground zones)
    if (b.jumpAirTimer > 0) {
      b.jumpAirTimer = Math.max(0, b.jumpAirTimer - dt);
      const dur = Math.max(0.05, b.jumpDuration);
      const t = Math.min(1, 1 - b.jumpAirTimer / dur);
      b.x = b.jumpStartX + (b.jumpTargetX - b.jumpStartX) * t;
      b.y = b.jumpStartY + (b.jumpTargetY - b.jumpStartY) * t;
      b.vx = (b.jumpTargetX - b.jumpStartX) / dur;
      b.vy = (b.jumpTargetY - b.jumpStartY) / dur;
      b.dashTimer = 0;

      if (b.jumpAirTimer <= 0) {
        const landed = this.map.resolveCircleMovement(b.jumpTargetX, b.jumpTargetY, radius);
        b.x = landed.x;
        b.y = landed.y;
        b.vx = 0;
        b.vy = 0;
        // Landing dust & shockwave ring
        this.spawnParticles(b.x, b.y, 14, '#22e6ff', 'ring', 190, 9, 0.34);
        this.spawnParticles(b.x, b.y, 10, '#e2e8f0', 'circle', 130, 6, 0.3);
        this.addScreenShake(0.14);
      }
      return;
    }

    // Stunned brawlers cannot act or move voluntarily
    if (b.stunTimer > 0) {
      b.vx = 0;
      b.vy = 0;
      b.dashTimer = 0;
      const resolved = this.map.resolveCircleMovement(b.x, b.y, radius);
      b.x = resolved.x;
      b.y = resolved.y;
      return;
    }

    // Dash override (Neon Assassin Dual-Dagger Dash / Shadow Strike)
    if ((b.dashTimer ?? 0) > 0) {
      b.dashTimer = Math.max(0, (b.dashTimer ?? 0) - dt);
      b.vx = Number.isFinite(b.dashVx) ? b.dashVx! : 0;
      b.vy = Number.isFinite(b.dashVy) ? b.dashVy! : 0;
      this.moveWithWallSlide(b, b.vx * dt, b.vy * dt, radius);
      return;
    }

    // Normal movement (guarded against NaN inputs)
    let moveX = Number.isFinite(input.moveX) ? input.moveX : 0;
    let moveY = Number.isFinite(input.moveY) ? input.moveY : 0;
    const moveMag = Math.hypot(moveX, moveY);
    if (moveMag > 1) {
      moveX /= moveMag;
      moveY /= moveMag;
    }

    // Compute speed modifiers (Adrenaline +40%, SpeedBuff +30%, Overcharge +15%, Zombie archetypes, Zone slow)
    let speedMult = 1.0;
    if (b.gadgetId === 'brawler_adrenaline' && b.gadget.active) {
      speedMult = 1.4;
    } else if (b.speedBuffTimer > 0) {
      speedMult = 1.3;
    }
    if (b.overchargeTimer > 0) {
      speedMult *= OVERCHARGE_SPEED_MULT;
    }
    if (isPveMode(this.state.config.mode) && !b.isZombie) {
      const ovc = countAugment(b, 'overclock');
      const kin = countAugment(b, 'kinetics');
      if (ovc > 0) speedMult *= 1 + 0.1 * ovc;
      if (kin > 0) speedMult *= 1 + 0.15 * kin;
    }
    if (b.isZombie) {
      // Zombies shamble: their speed is set against an average player, not against the class
      // whose sprite they borrow (a runner uses the Assassin sprite, which is the fastest class).
      const arch = b.zombieArchetype ?? 'runner';
      let ratio = ZOMBIE_SPEED_RATIO[arch];
      if (arch === 'runner' && this.frenzyZombieIds.has(b.id)) ratio *= OUTBREAK_FRENZY_SPEED_MULT;
      // Boss <50% HP frenzy phase (+12% speed).
      if (arch === 'boss' && b.hp < b.maxHp * 0.5) ratio *= 1.12;
      // Telegraphed lunge burst (the AI marks the burst phase with this intent), or any speed buff.
      if (b.aiDebug?.intent === 'zombie_lunge_burst' || b.speedBuffTimer > 0) ratio *= ZOMBIE_LUNGE_SPEED_MULT;
      speedMult *= (ratio * ZOMBIE_REF_SPEED) / def.moveSpeed;
    }
    const slowPenalty = this.getZoneSlowAt(b);
    speedMult *= 1 - slowPenalty;

    const speed = def.moveSpeed * speedMult;
    b.vx = moveX * speed;
    b.vy = moveY * speed;

    if (moveMag > 0.01) {
      this.moveWithWallSlide(b, b.vx * dt, b.vy * dt, radius);
    } else {
      const resolved = this.map.resolveCircleMovement(b.x, b.y, radius);
      b.x = resolved.x;
      b.y = resolved.y;
    }

    // Update aim angle when actively aiming
    if (input.isAiming && Number.isFinite(input.aimAngle)) {
      b.aimAngle = input.aimAngle;
    } else if (moveMag > 0.25 && !b.isPlayer) {
      b.aimAngle = Math.atan2(moveY, moveX);
    }

    // Universal Flash (buffered 140ms, Space / Shift, 3.5-tile blink)
    const wantsFlash = input.flashJustPressed || (buf !== undefined && buf.flashTimer > 0);
    if (wantsFlash && b.flashCooldown <= 0 && !b.isZombie) {
      if (buf) buf.flashTimer = 0;
      const flashAngle =
        moveMag > 0.15 ? Math.atan2(moveY, moveX) : b.aimAngle;
      const dest = this.map.flashBlink(
        b.x,
        b.y,
        flashAngle,
        FLASH_RANGE_TILES,
        radius
      );
      this.spawnParticles(b.x, b.y, 10, '#22e6ff', 'ring', 160, 7, 0.28);
      b.x = dest.x;
      b.y = dest.y;
      const kin = isPveMode(this.state.config.mode) ? countAugment(b, 'kinetics') : 0;
      b.flashCooldown = kin > 0 ? FLASH_COOLDOWN_SEC * Math.pow(0.75, kin) : FLASH_COOLDOWN_SEC;
      this.spawnParticles(b.x, b.y, 12, '#22e6ff', 'spark', 200, 7, 0.3);
      this.emitEvent({
        type: 'flash',
        x: b.x,
        y: b.y,
        classId: b.classId,
        team: b.team,
        brawlerId: b.id,
      });
    }

    // Super trigger (buffered 140ms)
    const wantsSuper = input.superJustPressed || (buf !== undefined && buf.superTimer > 0);
    if (wantsSuper && !reviving && b.superCharge >= 1.0) {
      if (buf) buf.superTimer = 0;
      const castAngle = this.resolveCastAngle(b, input);
      b.superCharge = 0;
      b.outOfCombatTimer = 0;
      b.isRegenerating = false;
      if (b.spawnShieldTimer > 0) {
        b.spawnShieldTimer = 0;
        b.spawnProtectTimer = 0;
      }
      executeSuperAbility(this, b, input, castAngle);
      return;
    }

    // Auto-Attack trigger (buffered 140ms)
    // Damage Bank locks out auto-attacks while it is banking.
    const banking = b.gadgetId === 'mech_damagebank' && b.gadget.active;
    const wantsAttack = input.attackJustPressed || (buf !== undefined && buf.attackTimer > 0);
    if (
      wantsAttack &&
      !reviving &&
      b.ammo >= 1.0 &&
      b.fireCooldown <= 0 &&
      !banking
    ) {
      if (buf) buf.attackTimer = 0;
      const castAngle = this.resolveCastAngle(b, input);
      const ammoSlotBefore = Math.floor(b.ammo);
      b.ammo = Math.max(0, b.ammo - 1.0);
      const frac = b.ammo - Math.floor(b.ammo);
      b.reloadTimer = ((1 - frac) * def.reloadSec) / reloadMult;
      // Adrenal Surge: +30% attack speed while active; Horde Rapid augment: +18%/stack cadence
      const adrenaline =
        b.gadgetId === 'brawler_adrenaline' && b.gadget.active ? 0.7 : 1;
      const rapid =
        isPveMode(this.state.config.mode) && !b.isZombie ? countAugment(b, 'rapid') : 0;
      const rapidDiv = rapid > 0 ? 1 + 0.18 * rapid : 1;
      // Dead Circuit Rig Mod: Overclock Coil (+20% fire rate).
      const coilDiv = b.rigMods.includes('coil') ? 1.2 : 1;
      b.fireCooldown = (def.attackCooldownSec * adrenaline) / (rapidDiv * coilDiv);
      b.attackAnimAngle = castAngle;
      b.attackAnimTimer = Math.max(
        0.24,
        Math.min(0.45, def.attackCooldownSec * 0.85)
      );
      b.outOfCombatTimer = 0;
      b.isRegenerating = false;
      if (b.spawnShieldTimer > 0) {
        b.spawnShieldTimer = 0;
        b.spawnProtectTimer = 0;
      }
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
    const speed = 740;
    const range = 5.4 * TILE_SIZE;
    const spread = [-0.22, 0, 0.22];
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
        radius: 8,
        damage: Math.round(def.baseDmg * 0.72),
        speed,
        maxRange: range,
        falloffExp: 1.6,
        minDamageRatio: 0.3,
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
    b.spawnShieldTimer = SPAWN_SHIELD_SEC;
    b.spawnProtectTimer = SPAWN_SHIELD_SEC;
    b.overchargeTimer = 0;
    b.jumpAirTimer = 0;
    b.jumpDuration = 0;
    b.jumpStartX = sx;
    b.jumpStartY = sy;
    b.jumpTargetX = sx;
    b.jumpTargetY = sy;
    b.bountyValue = 2;
    b.jesterMode = this.pickJesterMode();
    b.jesterBoxState.active = false;
    b.jesterBoxState.telegraphTimer = 0;
    b.jesterBoxTelegraph = '';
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
    b.gadget.active = false;
    b.gadget.activeTimer = 0;
    b.gadget.charge = 0;
    b.gadget.charge2 = 0;
    b.alive = true;
    b.downed = false;
    b.bleedoutTimer = 0;
    b.reviveProgress = 0;
    b.reviveTargetId = null;
    b.respawnTimer = 0;
    b.coresHeld = 0;
    const damagers = this.recentDamagers.get(b.id);
    if (damagers) damagers.clear();
    this.spawnParticles(b.x, b.y, 12, CLASSES[b.classId].colorHex, 'ring', 140, 8, 0.35);
  }

  private updateJumpPads(dt: number): void {
    const pads = this.state.jumpPads;
    if (pads.length === 0) return;

    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad.cooldown > 0) {
        pad.cooldown = Math.max(0, pad.cooldown - dt);
      }
      if (pad.triggerPulse > 0) {
        pad.triggerPulse = Math.max(0, pad.triggerPulse - dt * 2.5);
      }
      if (pad.cooldown > 0) continue;

      const nearby = this.spatialGrid.queryRadius(pad.x, pad.y, pad.radius, false);
      let launcher: BrawlerState | null = null;
      let bestDistSq = pad.radius * pad.radius;
      for (let j = 0; j < nearby.length; j++) {
        const b = nearby[j];
        if (!b.alive || b.jumpAirTimer > 0 || b.stunTimer > 0) continue;
        // Boss zombies are too heavy for Jump Pads
        if (b.zombieArchetype === 'boss') continue;
        const dx = b.x - pad.x;
        const dy = b.y - pad.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          launcher = b;
        }
      }

      if (launcher) {
        launcher.jumpAirTimer = pad.airDuration;
        launcher.jumpDuration = pad.airDuration;
        launcher.jumpStartX = launcher.x;
        launcher.jumpStartY = launcher.y;
        launcher.jumpTargetX = pad.targetX;
        launcher.jumpTargetY = pad.targetY;
        launcher.dashTimer = 0;
        launcher.aimAngle = pad.angle;
        pad.cooldown = pad.maxCooldown;
        pad.triggerPulse = 1.0;

        this.spawnParticles(pad.x, pad.y, 16, '#22e6ff', 'ring', 210, 9, 0.35);
        this.spawnPopup(pad.x, pad.y - 20, 'LAUNCH!', 0, 'status', '#22e6ff');
        this.emitEvent({
          type: 'jumpPad',
          x: pad.x,
          y: pad.y,
          classId: launcher.classId,
          team: launcher.team,
          brawlerId: launcher.id,
        });
      }
    }
  }

  private updateOverchargeNodes(dt: number): void {
    const nodes = this.state.overchargeNodes;
    if (nodes.length === 0) return;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      node.pulsePhase += dt * 4.0;

      if (!node.active) {
        node.respawnTimer = Math.max(0, node.respawnTimer - dt);
        if (node.respawnTimer <= 0) {
          node.active = true;
          this.spawnParticles(node.x, node.y, 14, '#fde047', 'ring', 170, 9, 0.38);
        }
        continue;
      }

      const pickupR = node.radius + BRAWLER_RADIUS * 0.6;
      const nearby = this.spatialGrid.queryRadius(node.x, node.y, pickupR, false);
      let picker: BrawlerState | null = null;
      let bestDistSq = pickupR * pickupR;
      for (let j = 0; j < nearby.length; j++) {
        const b = nearby[j];
        if (!b.alive || b.jumpAirTimer > 0 || b.isZombie) continue;
        const dx = b.x - node.x;
        const dy = b.y - node.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          picker = b;
        }
      }

      if (picker) {
        picker.overchargeTimer = OVERCHARGE_DURATION_SEC;
        picker.objectiveScore += 15;
        node.active = false;
        node.respawnTimer = node.respawnDuration;

        this.spawnPopup(picker.x, picker.y - 28, 'OVERCHARGE!', 0, 'status', '#fde047');
        this.spawnParticles(node.x, node.y, 20, '#fde047', 'spark', 220, 8, 0.42);
        this.addScreenShake(0.18);
        this.emitEvent({
          type: 'overcharge',
          x: node.x,
          y: node.y,
          classId: picker.classId,
          team: picker.team,
          label: 'OVERCHARGE',
          brawlerId: picker.id,
        });
      }
    }
  }

  private updateControlZone(dt: number): void {
    const cz = this.state.controlZone;
    if (!cz || this.state.config.mode !== 'control') return;

    let blueCount = 0;
    let redCount = 0;
    const rSq = cz.radius * cz.radius;
    const brawlers = this.state.brawlers;

    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive || b.jumpAirTimer > 0) continue;
      const dx = b.x - cz.x;
      const dy = b.y - cz.y;
      if (dx * dx + dy * dy <= rSq) {
        if (b.team === 'blue') blueCount++;
        else redCount++;
      }
    }

    cz.blueCount = blueCount;
    cz.redCount = redCount;
    cz.contested = blueCount > 0 && redCount > 0;

    const prevOwner = this.controlLastOwner;

    if (blueCount > 0 && redCount === 0) {
      cz.controllingTeam = 'blue';
      const allyMult = blueCount >= 3 ? 1.6 : blueCount === 2 ? 1.35 : 1.0;
      const rate = (100 / 30) * allyMult; // 30s solo, faster with 2+ allies
      cz.blueProgress = Math.min(100, cz.blueProgress + rate * dt);

      for (let i = 0; i < brawlers.length; i++) {
        const b = brawlers[i];
        if (!b.alive || b.team !== 'blue' || b.jumpAirTimer > 0) continue;
        const dx = b.x - cz.x;
        const dy = b.y - cz.y;
        if (dx * dx + dy * dy <= rSq) {
          b.objectiveScore += dt * 10;
        }
      }

      if (prevOwner !== 'blue') {
        this.controlLastOwner = 'blue';
        this.emitEvent({ type: 'controlCapture', x: cz.x, y: cz.y, team: 'blue', value: Math.floor(cz.blueProgress) });
      }
      const milestone = Math.floor(cz.blueProgress / 25) * 25;
      if (milestone > this.controlBlueMilestone && milestone > 0) {
        this.controlBlueMilestone = milestone;
        this.emitEvent({ type: 'controlCapture', x: cz.x, y: cz.y, team: 'blue', value: milestone });
      }
    } else if (redCount > 0 && blueCount === 0) {
      cz.controllingTeam = 'red';
      const allyMult = redCount >= 3 ? 1.6 : redCount === 2 ? 1.35 : 1.0;
      const rate = (100 / 30) * allyMult;
      cz.redProgress = Math.min(100, cz.redProgress + rate * dt);

      for (let i = 0; i < brawlers.length; i++) {
        const b = brawlers[i];
        if (!b.alive || b.team !== 'red' || b.jumpAirTimer > 0) continue;
        const dx = b.x - cz.x;
        const dy = b.y - cz.y;
        if (dx * dx + dy * dy <= rSq) {
          b.objectiveScore += dt * 10;
        }
      }

      if (prevOwner !== 'red') {
        this.controlLastOwner = 'red';
        this.emitEvent({ type: 'controlCapture', x: cz.x, y: cz.y, team: 'red', value: Math.floor(cz.redProgress) });
      }
      const milestone = Math.floor(cz.redProgress / 25) * 25;
      if (milestone > this.controlRedMilestone && milestone > 0) {
        this.controlRedMilestone = milestone;
        this.emitEvent({ type: 'controlCapture', x: cz.x, y: cz.y, team: 'red', value: milestone });
      }
    } else {
      cz.controllingTeam = null;
    }

    // Overtime at 99% when losing team contests, or at 0:00 while contested / trailing team capturing
    const nearWinContested =
      cz.contested && (cz.blueProgress >= 99 || cz.redProgress >= 99);
    const timeUpOvertime =
      this.state.matchTimeRemaining <= 0 &&
      (cz.contested ||
        (cz.controllingTeam === 'blue' && cz.blueProgress < cz.redProgress) ||
        (cz.controllingTeam === 'red' && cz.redProgress < cz.blueProgress));

    if (nearWinContested || timeUpOvertime) {
      cz.overtime = true;
      this.controlOvertimeTimer += dt;
      if (cz.contested) {
        if (cz.blueProgress >= 99.5) cz.blueProgress = 99.5;
        if (cz.redProgress >= 99.5) cz.redProgress = 99.5;
      }
    } else {
      cz.overtime = false;
      this.controlOvertimeTimer = 0;
    }

    this.state.blueScore = Math.floor(cz.blueProgress);
    this.state.redScore = Math.floor(cz.redProgress);
  }

  private updateHorde(dt: number): void {
    const horde = this.state.horde;
    if (!horde || this.state.config.mode !== 'horde') return;

    // Safely prune dead zombies outside the brawler update loop
    const brawlers = this.state.brawlers;
    for (let i = brawlers.length - 1; i >= 0; i--) {
      const b = brawlers[i];
      if (b.isZombie && !b.alive) {
        brawlers.splice(i, 1);
        this.brawlerById.delete(b.id);
        this.spawnIndexById.delete(b.id);
        this.inputBuffers.delete(b.id);
        this.recentDamagers.delete(b.id);
      }
    }

    // Tick Between-Wave Cyber-Augment Draft concurrently so 3.5s intermission pacing stays crisp
    if (horde.augmentDraftActive) {
      horde.augmentTimer = Math.max(0, horde.augmentTimer - dt);
      if (horde.augmentTimer <= 0 && horde.augmentChoices.length > 0) {
        this.selectHordeAugment(horde.augmentChoices[0]);
      }
    }

    if (horde.intermissionTimer > 0) {
      horde.intermissionTimer = Math.max(0, horde.intermissionTimer - dt);
      if (horde.intermissionTimer <= 0) {
        const nextWave = horde.wave + 1;
        this.prepareHordeWave(nextWave, this.state.config);
        this.emitEvent({
          type: 'waveStart',
          value: nextWave,
          label: horde.stageTitle,
        });
      }
      return;
    }

    // Mech Bastion Protocol: pulse +350 HP squad shield every 6s to nearby Blue allies
    this.mechBastionTimer -= dt;
    if (this.mechBastionTimer <= 0) {
      this.mechBastionTimer = 6.0;
      for (let i = 0; i < brawlers.length; i++) {
        const m = brawlers[i];
        if (!m.alive || m.isZombie || m.team !== 'blue' || m.classId !== 'mech') continue;
        const near = this.spatialGrid.queryRadius(m.x, m.y, 5.5 * TILE_SIZE);
        for (let j = 0; j < near.length; j++) {
          const ally = near[j];
          if (!ally.alive || ally.team !== 'blue' || ally.isZombie) continue;
          ally.shieldHp = Math.min(2200, ally.shieldHp + 350);
          ally.shieldTimer = Math.max(ally.shieldTimer, 3.5);
          this.spawnPopup(ally.x, ally.y - 24, '+350 SHIELD', 350, 'shield', '#38bdf8');
        }
        this.spawnParticles(m.x, m.y, 12, '#38bdf8', 'ring', 170, 9, 0.35);
      }
    }

    // Count live zombies & update boss HP telemetry
    let liveZombies = 0;
    let boss: BrawlerState | null = null;
    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.isZombie || !b.alive) continue;
      liveZombies++;
      if (b.zombieArchetype === 'boss') {
        boss = b;
      }
    }

    if (boss) {
      const enraged = boss.hp < boss.maxHp * 0.5;
      horde.bossActive = true;
      horde.bossHp = Math.max(0, Math.round(boss.hp));
      horde.bossMaxHp = boss.maxHp;
      horde.bossEnraged = enraged;

      // Telegraphed Boss Shockwave Slam (faster during <50% HP frenzy)
      if (boss.stunTimer <= 0 && boss.jumpAirTimer <= 0) {
        this.bossSlamTimer -= dt;
        if (this.bossSlamTimer <= 0) {
          this.bossSlamTimer = enraged ? 3.8 : 5.2;
          const slamRadius = (horde.wave >= HORDE_MAX_WAVES ? 3.4 : 2.9) * TILE_SIZE;
          this.spawnZone({
            ownerId: boss.id,
            team: 'red',
            type: 'boss_slam_telegraph',
            x: boss.x,
            y: boss.y,
            radius: slamRadius,
            duration: enraged ? 0.72 : 0.85,
            tickInterval: 2.0,
            damagePerTick: enraged ? 720 : 560,
            colorHex: enraged ? '#ff2ebd' : '#f43f5e',
            telegraphLabel: enraged ? 'FRENZY SLAM' : 'BOSS SLAM',
          });
          this.spawnParticles(boss.x, boss.y, 12, '#ff2ebd', 'ring', 160, 9, 0.35);
        }
      }
    } else {
      horde.bossActive = false;
      horde.bossHp = 0;
      horde.bossEnraged = false;
    }

    // Update & collect Zombie Supply Drops (Nano-Medkit / Overcharge)
    const drops = horde.supplyDrops;
    const pickupR = BRAWLER_RADIUS + 18;
    const pickupRSq = pickupR * pickupR;
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i];
      if (!d.active) {
        drops.splice(i, 1);
        continue;
      }
      d.bobPhase += dt * 4.5;
      d.ttl -= dt;
      if (d.ttl <= 0) {
        drops.splice(i, 1);
        continue;
      }
      const near = this.spatialGrid.queryRadius(d.x, d.y, pickupR, false);
      let picker: BrawlerState | null = null;
      let bestDistSq = pickupRSq;
      for (let j = 0; j < near.length; j++) {
        const b = near[j];
        if (!b.alive || b.team !== 'blue' || b.jumpAirTimer > 0) continue;
        const dx = b.x - d.x;
        const dy = b.y - d.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          picker = b;
        }
      }
      if (picker) {
        d.active = false;
        drops.splice(i, 1);
        if (d.kind === 'medkit') {
          const healAmt = Math.round(picker.maxHp * 0.38);
          this.applyHeal(picker, healAmt, picker, false);
          this.spawnPopup(picker.x, picker.y - 26, `NANO MEDKIT +${healAmt}`, healAmt, 'heal', '#22f59a');
          this.spawnParticles(d.x, d.y, 14, '#22f59a', 'circle', 160, 7, 0.35);
        } else {
          picker.overchargeTimer = OVERCHARGE_DURATION_SEC;
          this.spawnPopup(picker.x, picker.y - 26, 'OVERCHARGE!', 0, 'status', '#fde047');
          this.spawnParticles(d.x, d.y, 16, '#fde047', 'spark', 190, 7, 0.38);
        }
        picker.objectiveScore += 15;
        this.emitEvent({
          type: 'supplyPickup',
          x: d.x,
          y: d.y,
          team: picker.team,
          classId: picker.classId,
          label: d.kind === 'medkit' ? 'MEDKIT' : 'OVERCHARGE',
          brawlerId: picker.id,
        });
      }
    }

    // Trickle spawn remaining queued zombies smoothly with team-size-fair concurrency cap
    const maxConcurrent =
      this.state.config.teamSize === 1
        ? 4
        : this.state.config.teamSize === 2
          ? 7
          : 15;
    if (this.hordeSpawnQueue.length > 0 && liveZombies < maxConcurrent) {
      this.hordeSpawnTimer -= dt;
      if (this.hordeSpawnTimer <= 0) {
        const nextArch = this.hordeSpawnQueue.shift()!;
        this.spawnZombie(nextArch, horde.wave);
        liveZombies++;
        this.hordeSpawnTimer = nextArch === 'boss' ? 0.5 : 0.25;
      }
    }

    horde.zombiesRemaining = liveZombies + this.hordeSpawnQueue.length;
    const totalW = Math.max(1, horde.totalWaveZombies);
    const waveFrac = Math.max(0, Math.min(1, 1 - horde.zombiesRemaining / totalW));
    if (horde.wave <= HORDE_MAX_WAVES) {
      horde.sectorProgress = Math.min(
        100,
        Math.round((((horde.wave - 1) + waveFrac) / HORDE_MAX_WAVES) * 100)
      );
    } else {
      horde.sectorProgress = Math.min(100, Math.round(waveFrac * 100));
    }
    this.state.blueScore = horde.score;
    this.state.redScore = horde.wave;

    // Check wave completion
    if (horde.zombiesRemaining <= 0) {
      if (!horde.endless && horde.wave >= HORDE_MAX_WAVES) {
        horde.sectorProgress = 100;
        this.finishMatch('blue', `Cleared all ${HORDE_MAX_WAVES} Cyber-Zombie Waves!`);
        return;
      }

      // Wave cleared! Intermission: revive downed Blue allies, heal +45% (+60% Solo), replenish Phoenix Core, refresh Overcharge Nodes
      horde.intermissionTimer = HORDE_INTERMISSION_SEC;
      if (horde.endless && horde.wave >= HORDE_MAX_WAVES) {
        this.state.matchTimeRemaining = Math.min(360, this.state.matchTimeRemaining + 75);
      }
      this.emitEvent({
        type: 'waveClear',
        value: horde.wave,
        label: `WAVE ${horde.wave} CLEARED`,
      });

      const waveHealPct = this.state.config.teamSize === 1 ? 0.62 : 0.45;
      for (let i = 0; i < brawlers.length; i++) {
        const b = brawlers[i];
        if (b.team !== 'blue' || b.isZombie) continue;
        if (this.state.config.teamSize === 1) {
          b.phoenixCharges = 1;
        }
        if (!b.alive) {
          this.respawnBrawler(b);
        } else {
          const healAmt = Math.round(b.maxHp * waveHealPct);
          this.applyHeal(b, healAmt, b, false);
        }
      }
      for (let i = 0; i < this.state.overchargeNodes.length; i++) {
        const node = this.state.overchargeNodes[i];
        node.active = true;
        node.respawnTimer = 0;
      }

      // Between-Wave Cyber-Augment Draft (Waves 1..4 in Standard, every wave in Endless)
      const choices = this.pickHordeAugmentChoices();
      horde.augmentChoices = choices;
      const hasHumanPlayer = brawlers.some((b) => b.isPlayer && b.team === 'blue');
      if (hasHumanPlayer) {
        horde.augmentDraftActive = true;
        horde.augmentTimer = HORDE_AUGMENT_DRAFT_SEC;
      } else {
        // Headless / bot-only runs auto-pick immediately with zero stall
        horde.augmentDraftActive = true;
        this.selectHordeAugment(choices[0]);
      }
    }
  }

  // ===========================================================================
  // Dead Circuit ('outbreak') — round-based PvE survival
  // ===========================================================================

  private initOutbreakMode(config: MatchConfig): void {
    const breaches = this.selectOutbreakBreaches();
    const stations = this.selectOutbreakStations(breaches);
    const outbreak: OutbreakState = {
      round: 0,
      roundType: 'normal',
      roundTitle: '',
      intermissionTimer: 0,
      zombiesRemaining: 0,
      totalRoundZombies: 0,
      salvage: OUTBREAK_START_SALVAGE,
      salvageEarned: 0,
      breaches,
      stations,
      supplyDrops: [],
      doubleSalvageTimer: 0,
      overclockTimer: 0,
      killsSinceSurge: 0,
      surgePityAt: OUTBREAK_SURGE_PITY_KILLS,
      prompt: null,
      squadWiped: false,
      downsThisRun: 0,
      revivesThisRun: 0,
    };
    this.state.outbreak = outbreak;
    this.outbreakBreachQueues = breaches.map(() => []);
    this.outbreakRoundActive = false;
    this.prepareOutbreakRound(1);
    void config;
  }

  /** Perimeter floor tiles far from Blue spawns, spread around the arena. */
  private selectOutbreakBreaches(): BreachPointState[] {
    const grid = this.state.grid;
    const candidates: { col: number; row: number }[] = [];
    for (let row = 0; row < GRID_HEIGHT; row++) {
      for (let col = 0; col < GRID_WIDTH; col++) {
        const edge = row <= 1 || row >= GRID_HEIGHT - 2 || col <= 1 || col >= GRID_WIDTH - 2;
        if (!edge || grid[row][col] !== 0) continue;
        let nearSpawn = false;
        for (const s of BLUE_SPAWNS) {
          if (Math.hypot(col - s.x, row - s.y) < 10) nearSpawn = true;
        }
        if (!nearSpawn) candidates.push({ col, row });
      }
    }
    const cx = (GRID_WIDTH - 1) / 2;
    const cy = (GRID_HEIGHT - 1) / 2;
    candidates.sort(
      (a, b) => Math.atan2(a.row - cy, a.col - cx) - Math.atan2(b.row - cy, b.col - cx)
    );
    const chosen: { col: number; row: number }[] = [];
    for (const spacing of [OUTBREAK_BREACH_MIN_SPACING_TILES, 4, 2]) {
      for (const c of candidates) {
        if (chosen.length >= OUTBREAK_BREACH_MAX) break;
        if (chosen.some((o) => Math.hypot(o.col - c.col, o.row - c.row) < spacing)) continue;
        chosen.push(c);
      }
      if (chosen.length >= OUTBREAK_BREACH_MIN) break;
    }
    return chosen.map((c, i) => {
      const pos = tileToWorldCenter(c.col, c.row);
      return {
        id: `breach_${i}`,
        col: c.col,
        row: c.row,
        x: pos.x,
        y: pos.y,
        planks: OUTBREAK_BREACH_PLANKS,
        maxPlanks: OUTBREAK_BREACH_PLANKS,
        tearProgress: 0,
        queued: 0,
        spawnCooldown: 0,
        pulse: 0,
      };
    });
  }

  /** Walkable tiles against a wall, away from the core and the breaches, one per station kind. */
  private selectOutbreakStations(breaches: BreachPointState[]): OutbreakStationState[] {
    const grid = this.state.grid;
    const candidates: { col: number; row: number; score: number }[] = [];
    for (let row = 6; row < GRID_HEIGHT - 6; row++) {
      for (let col = 2; col < GRID_WIDTH - 2; col++) {
        if (grid[row][col] !== 0) continue;
        const dc = Math.hypot(col - CENTRAL_CORE_TILE.x, row - CENTRAL_CORE_TILE.y);
        if (dc < 3.5) continue;
        let wallAdj = 0;
        const neighbours = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (const [dx, dy] of neighbours) {
          if (grid[row + dy]?.[col + dx] === 1) wallAdj++;
        }
        if (wallAdj === 0) continue;
        if (breaches.some((b) => Math.hypot(b.col - col, b.row - row) < 5)) continue;
        candidates.push({ col, row, score: wallAdj + Math.abs(dc - 8) * 0.1 });
      }
    }
    candidates.sort((a, b) => b.score - a.score || a.row - b.row || a.col - b.col);
    const chosen: { col: number; row: number }[] = [];
    for (const spacing of [6, 4, 2]) {
      for (const c of candidates) {
        if (chosen.length >= OUTBREAK_STATION_DEFS.length) break;
        if (chosen.some((o) => Math.hypot(o.col - c.col, o.row - c.row) < spacing)) continue;
        chosen.push(c);
      }
      if (chosen.length >= OUTBREAK_STATION_DEFS.length) break;
    }
    return OUTBREAK_STATION_DEFS.slice(0, chosen.length).map((def, i) => {
      const pos = tileToWorldCenter(chosen[i].col, chosen[i].row);
      return {
        id: `station_${def.kind}`,
        kind: def.kind,
        col: chosen[i].col,
        row: chosen[i].row,
        x: pos.x,
        y: pos.y,
        cost: def.baseCost,
        cooldown: 0,
        maxCooldown: OUTBREAK_STATION_COOLDOWN_SEC,
        uses: 0,
        holdProgress: 0,
      };
    });
  }

  private prepareOutbreakRound(round: number): void {
    const o = this.state.outbreak;
    if (!o) return;
    const config = this.state.config;
    const type = outbreakRoundType(round);
    const budget = outbreakRoundBudget(round, config.teamSize);
    const queue: ZombieArchetype[] = [];
    if (type === 'frenzy') {
      for (let i = 0; i < budget; i++) queue.push('runner');
    } else {
      const spitters = round >= 3 ? Math.round(budget * 0.22) : 0;
      const brutes = round >= 5 ? Math.max(1, Math.round(budget * 0.12)) : 0;
      const runners = Math.max(2, budget - spitters - brutes);
      const maxLen = Math.max(runners, spitters, brutes);
      for (let i = 0; i < maxLen; i++) {
        if (i < runners) queue.push('runner');
        if (i < spitters) queue.push('spitter');
        if (i < brutes) queue.push('brute');
      }
      if (type === 'boss') queue.push('boss');
    }
    for (let i = 0; i < this.outbreakBreachQueues.length; i++) {
      this.outbreakBreachQueues[i].length = 0;
    }
    for (let i = 0; i < queue.length; i++) {
      this.outbreakBreachQueues[i % this.outbreakBreachQueues.length].push(queue[i]);
    }
    for (let i = 0; i < o.breaches.length; i++) {
      o.breaches[i].queued = this.outbreakBreachQueues[i].length;
      o.breaches[i].tearProgress = 0;
    }
    o.round = round;
    o.roundType = type;
    o.roundTitle =
      type === 'frenzy'
        ? `ROUND ${round} — FRENZY`
        : type === 'boss'
          ? `ROUND ${round} — APEX BOSS`
          : `ROUND ${round}`;
    o.totalRoundZombies = queue.length;
    o.zombiesRemaining = queue.length;
    o.intermissionTimer = 0;
    this.outbreakRoundActive = true;
    this.state.redScore = round;

    // Bled-out squad members return at the start of a round with half HP.
    for (const b of this.state.brawlers) {
      if (b.team !== 'blue' || b.isZombie || b.alive) continue;
      this.respawnBrawler(b);
      b.hp = Math.round(b.maxHp * OUTBREAK_RETURN_HP_FRACTION);
      b.spawnShieldTimer = 2.0;
      b.spawnProtectTimer = 2.0;
    }
    this.emitEvent({
      type: type === 'normal' ? 'roundStart' : 'specialRound',
      value: round,
      label: o.roundTitle,
    });
  }

  private spawnOutbreakZombie(archetype: ZombieArchetype, breach: BreachPointState): BrawlerState {
    const config = this.state.config;
    const o = this.state.outbreak;
    const round = o ? o.round : 1;
    const diffScale =
      config.difficulty === 'easy' ? 0.78 : config.difficulty === 'hard' ? 1.56 : 1.22;
    const teamScale = config.teamSize === 1 ? 0.52 : config.teamSize === 2 ? 0.74 : 1.0;
    const hpMult = outbreakHpMultiplier(round) * diffScale * teamScale;
    const frenzy = o?.roundType === 'frenzy';
    const x = Math.max(
      TILE_SIZE,
      Math.min(WORLD_WIDTH - TILE_SIZE, breach.x + (this.rng() - 0.5) * 20)
    );
    const y = Math.max(
      TILE_SIZE,
      Math.min(WORLD_HEIGHT - TILE_SIZE, breach.y + (this.rng() - 0.5) * 20)
    );

    let classId: ClassId = 'assassin';
    let gadgetId: GadgetId = 'assassin_dashfrenzy';
    let name = 'CYBER-RUNNER';
    let hp = 1100;
    let radius = BRAWLER_RADIUS * 0.9;
    if (archetype === 'spitter') {
      classId = 'medic';
      gadgetId = 'medic_redgun';
      name = 'TOXIC SPITTER';
      hp = 1300;
      radius = BRAWLER_RADIUS;
    } else if (archetype === 'brute') {
      classId = 'mech';
      gadgetId = 'mech_taunt';
      name = 'CORRUPTED BRUTE';
      hp = 2750;
      radius = BRAWLER_RADIUS * 1.08;
    } else if (archetype === 'boss') {
      classId = 'mech';
      gadgetId = 'mech_taunt';
      name = `APEX TITAN MK-${round}`;
      hp = 5400;
      radius = BRAWLER_RADIUS * 1.14;
    }
    hp = Math.round(hp * hpMult * (frenzy ? OUTBREAK_FRENZY_HP_MULT : 1));

    const z = this.createZombieBrawler(archetype, name, classId, gadgetId, x, y, hp, radius);
    if (frenzy) this.frenzyZombieIds.add(z.id);
    if (archetype === 'boss') {
      this.addScreenShake(0.45);
      // fall through to the return below
      this.emitEvent({
        type: 'bossSpawn',
        x,
        y,
        classId: 'mech',
        team: 'red',
        label: name,
        brawlerId: z.id,
      });
    }
    return z;
  }

  private awardSalvage(base: number, x: number, y: number): void {
    const o = this.state.outbreak;
    if (!o) return;
    const amount = Math.round(base * (o.doubleSalvageTimer > 0 ? 2 : 1));
    o.salvage += amount;
    o.salvageEarned += amount;
    this.emitEvent({ type: 'salvage', x, y, team: 'blue', value: amount });
  }

  private enterDowned(b: BrawlerState, attacker: BrawlerState): void {
    b.downed = true;
    b.hp = 0;
    b.bleedoutTimer = OUTBREAK_BLEEDOUT_SEC;
    b.vx = 0;
    b.vy = 0;
    b.dashTimer = 0;
    b.stunTimer = 0;
    b.shieldTimer = 0;
    b.shieldHp = 0;
    b.invisTimer = 0;
    b.speedBuffTimer = 0;
    b.overchargeTimer = 0;
    b.burnTimer = 0;
    b.poisonTimer = 0;
    b.gadget.active = false;
    b.gadget.activeTimer = 0;
    b.reviveTargetId = null;
    b.reviveProgress = 0;
    b.visibleToEnemy = false;
    b.lastDamagedBy = attacker.id;
    const o = this.state.outbreak;
    if (o) o.downsThisRun += 1;
    const buf = this.inputBuffers.get(b.id);
    if (buf) resetInputBuffer(buf);
    this.killThisStep = true;
    this.lastKillX = b.x;
    this.lastKillY = b.y;
    this.spawnParticles(b.x, b.y, 14, '#f43f5e', 'ring', 170, 9, 0.4);
    this.spawnPopup(b.x, b.y - 30, 'DOWN!', 0, 'status', '#f43f5e');
    this.emitEvent({
      type: 'downed',
      x: b.x,
      y: b.y,
      team: b.team,
      classId: b.classId,
      brawlerId: b.id,
      label: `${b.name} IS DOWN`,
    });
  }

  private reviveBrawler(b: BrawlerState, hpFraction: number, label: string): void {
    b.downed = false;
    b.alive = true;
    b.hp = Math.max(1, Math.round(b.maxHp * hpFraction));
    b.bleedoutTimer = 0;
    b.stunTimer = 0;
    b.burnTimer = 0;
    b.poisonTimer = 0;
    b.spawnShieldTimer = 2.0;
    b.spawnProtectTimer = 2.0;
    b.vx = 0;
    b.vy = 0;
    const o = this.state.outbreak;
    if (o) o.revivesThisRun += 1;
    this.spawnParticles(b.x, b.y, 18, '#22f59a', 'ring', 190, 9, 0.4);
    this.spawnPopup(b.x, b.y - 30, label, 0, 'status', '#22f59a');
    this.emitEvent({
      type: 'revived',
      x: b.x,
      y: b.y,
      team: b.team,
      classId: b.classId,
      brawlerId: b.id,
      label,
    });
  }

  private spawnOutbreakDrop(x: number, y: number, kind: SurgeKind): void {
    const o = this.state.outbreak;
    if (!o || o.supplyDrops.length >= OUTBREAK_MAX_DROPS) return;
    o.supplyDrops.push({
      id: this.nextEntityId('surge'),
      kind,
      x,
      y,
      radius: 22,
      active: true,
      bobPhase: this.rng() * Math.PI * 2,
      ttl: OUTBREAK_DROP_TTL_SEC,
    });
  }

  private applySurge(picker: BrawlerState, d: SupplyDropState): void {
    const o = this.state.outbreak;
    if (!o) return;
    const kind = d.kind as SurgeKind;
    let label = 'SURGE';
    if (kind === 'full_charge') {
      picker.superCharge = 1;
      picker.gadget.cooldown = 0;
      if (picker.gadgetId === 'hunter_mines') picker.gadget.charges = 3;
      picker.ammo = picker.maxAmmo;
      label = 'FULL CHARGE';
    } else if (kind === 'double_salvage') {
      o.doubleSalvageTimer = OUTBREAK_DOUBLE_SALVAGE_SEC;
      label = 'DOUBLE SALVAGE';
    } else if (kind === 'overclock') {
      o.overclockTimer = OUTBREAK_OVERCLOCK_SEC;
      label = 'OVERCLOCK';
    } else if (kind === 'emp') {
      label = 'EMP';
      const victims = this.state.brawlers.filter(
        (b) => b.isZombie && b.alive && b.zombieArchetype !== 'boss'
      );
      this.suppressSurgeCount = true;
      for (const z of victims) this.applyDamage(z, z.hp + 1, picker, false);
      this.suppressSurgeCount = false;
      this.addScreenShake(0.5);
      this.emitEvent({ type: 'emp', x: picker.x, y: picker.y, team: 'blue', brawlerId: picker.id, label });
    }
    picker.objectiveScore += 20;
    this.spawnParticles(d.x, d.y, 20, '#38bdf8', 'ring', 210, 9, 0.4);
    this.spawnPopup(picker.x, picker.y - 28, label, 0, 'status', '#38bdf8');
    this.emitEvent({
      type: 'surge',
      x: d.x,
      y: d.y,
      team: 'blue',
      classId: picker.classId,
      brawlerId: picker.id,
      label,
    });
  }

  private buyOutbreakStation(buyer: BrawlerState, s: OutbreakStationState): void {
    const o = this.state.outbreak;
    if (!o) return;
    const def = OUTBREAK_STATION_DEFS.find((d) => d.kind === s.kind);
    const fail = (why: string): void => {
      this.spawnPopup(buyer.x, buyer.y - 30, why, 0, 'status', '#f43f5e');
      this.emitEvent({ type: 'buyFail', x: s.x, y: s.y, team: 'blue', brawlerId: buyer.id, label: why });
    };
    if (s.cooldown > 0) {
      fail('RECHARGING');
      return;
    }
    if (o.salvage < s.cost) {
      fail('NOT ENOUGH SALVAGE');
      return;
    }
    const rig = RIG_MOD_BY_STATION[s.kind];
    if (rig) {
      if (buyer.rigMods.includes(rig)) {
        fail('ALREADY INSTALLED');
        return;
      }
      if (buyer.rigMods.length >= OUTBREAK_MAX_RIG_MODS) {
        fail('RIG SLOTS FULL');
        return;
      }
    }

    o.salvage -= s.cost;
    s.cooldown = s.maxCooldown;
    s.uses += 1;
    if (s.kind === 'blind_cache') {
      const fresh = HORDE_AUGMENT_ORDER.filter((id) => !buyer.hordeAugments.includes(id));
      const src = fresh.length > 0 ? fresh : HORDE_AUGMENT_ORDER;
      const id = src[Math.floor(this.rng() * src.length)];
      this.applyAugmentToBrawler(buyer, id);
      s.cost = Math.min(OUTBREAK_CACHE_COST_CAP, s.cost + OUTBREAK_CACHE_COST_STEP);
    } else if (s.kind === 'rig_plating') {
      buyer.rigMods.push('plating');
      buyer.maxHp = Math.round(buyer.maxHp * 1.35);
      buyer.hp = buyer.maxHp;
    } else if (s.kind === 'rig_coil') {
      buyer.rigMods.push('coil');
    } else if (s.kind === 'rig_secondwind') {
      buyer.rigMods.push('secondwind');
      buyer.secondWindCharges = 1;
    } else if (s.kind === 'charge') {
      buyer.superCharge = 1;
      buyer.gadget.cooldown = 0;
      if (buyer.gadgetId === 'hunter_mines') buyer.gadget.charges = 3;
      buyer.ammo = buyer.maxAmmo;
    } else if (s.kind === 'stim') {
      this.applyHeal(buyer, Math.round(buyer.maxHp * 0.5), buyer, false);
    }
    this.spawnParticles(s.x, s.y, 18, '#22e6ff', 'ring', 190, 9, 0.4);
    this.spawnPopup(buyer.x, buyer.y - 34, def ? def.label : 'PURCHASED', 0, 'status', '#22e6ff');
    this.emitEvent({
      type: 'buy',
      x: s.x,
      y: s.y,
      team: 'blue',
      classId: buyer.classId,
      brawlerId: buyer.id,
      label: def ? def.label : s.kind,
      value: s.cost,
    });
  }

  private repairOutbreakBreach(by: BrawlerState, br: BreachPointState): void {
    const o = this.state.outbreak;
    if (!o || br.planks >= br.maxPlanks) return;
    if (o.salvage < OUTBREAK_REPAIR_COST) {
      if (by.isPlayer) {
        this.spawnPopup(by.x, by.y - 30, 'NOT ENOUGH SALVAGE', 0, 'status', '#f43f5e');
        this.emitEvent({ type: 'buyFail', x: br.x, y: br.y, team: 'blue', brawlerId: by.id, label: 'NOT ENOUGH SALVAGE' });
      }
      return;
    }
    o.salvage -= OUTBREAK_REPAIR_COST;
    br.planks += 1;
    br.tearProgress = 0;
    br.pulse = 1;
    this.spawnParticles(br.x, br.y, 8, '#fde047', 'spark', 140, 6, 0.3);
    this.emitEvent({ type: 'breachRepair', x: br.x, y: br.y, team: 'blue', brawlerId: by.id, value: br.planks });
  }

  private updateOutbreakDowned(dt: number): void {
    const o = this.state.outbreak;
    if (!o) return;
    const brawlers = this.state.brawlers;
    const rangeSq = (OUTBREAK_REVIVE_RANGE_TILES * TILE_SIZE) ** 2;

    for (const b of brawlers) {
      if (b.reviveTargetId === null) continue;
      const target = this.brawlerById.get(b.reviveTargetId);
      if (!target || !target.downed || !b.alive || b.downed) {
        b.reviveTargetId = null;
        b.reviveProgress = 0;
      }
    }

    for (const d of brawlers) {
      if (d.team !== 'blue' || d.isZombie || !d.downed) continue;
      if (this.secondWindTimers.has(d.id)) continue;
      d.bleedoutTimer -= dt;

      let reviver: BrawlerState | null = null;
      for (const r of brawlers) {
        if (r.team !== 'blue' || r.isZombie || !r.alive || r.downed || r.id === d.id) continue;
        if (r.reviveTargetId !== null && r.reviveTargetId !== d.id) continue;
        const dx = r.x - d.x;
        const dy = r.y - d.y;
        if (dx * dx + dy * dy <= rangeSq) {
          reviver = r;
          break;
        }
      }
      if (reviver) {
        if (reviver.reviveTargetId !== d.id) {
          reviver.reviveTargetId = d.id;
          reviver.reviveProgress = 0;
        }
        reviver.reviveProgress = Math.min(1, reviver.reviveProgress + dt / OUTBREAK_REVIVE_SEC);
        if (reviver.reviveProgress >= 1) {
          reviver.reviveTargetId = null;
          reviver.reviveProgress = 0;
          this.reviveBrawler(d, OUTBREAK_REVIVE_HP_FRACTION, 'REVIVED');
        }
      }

      if (d.downed && d.bleedoutTimer <= 0) {
        d.downed = false;
        d.alive = false;
        d.deaths += 1;
        d.vx = 0;
        d.vy = 0;
        d.visibleToEnemy = false;
        d.respawnTimer = 0;
        this.emitEvent({
          type: 'bleedout',
          x: d.x,
          y: d.y,
          team: d.team,
          classId: d.classId,
          brawlerId: d.id,
          label: `${d.name} BLED OUT`,
        });
      }
    }
  }

  private updateOutbreakInteraction(dt: number): void {
    const o = this.state.outbreak;
    if (!o) return;
    o.prompt = null;
    const stationRangeSq = (OUTBREAK_STATION_RANGE_TILES * TILE_SIZE) ** 2;
    const repairRangeSq = (OUTBREAK_REPAIR_RANGE_TILES * TILE_SIZE) ** 2;

    for (const b of this.state.brawlers) {
      if (b.team !== 'blue' || b.isZombie || !b.alive || b.downed) continue;
      const input = b.isPlayer ? this.pendingPlayerInput : this.botInputs.get(b.id);
      const holding =
        Boolean(input && input.interactPressed) &&
        b.reviveTargetId === null &&
        b.stunTimer <= 0;

      let breach: BreachPointState | null = null;
      let breachDSq = repairRangeSq;
      for (const br of o.breaches) {
        if (br.planks >= br.maxPlanks) continue;
        const dx = br.x - b.x;
        const dy = br.y - b.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= breachDSq) {
          breachDSq = dSq;
          breach = br;
        }
      }

      let station: OutbreakStationState | null = null;
      let stationDSq = stationRangeSq;
      if (b.isPlayer) {
        for (const s of o.stations) {
          const dx = s.x - b.x;
          const dy = s.y - b.y;
          const dSq = dx * dx + dy * dy;
          if (dSq <= stationDSq) {
            stationDSq = dSq;
            station = s;
          }
        }
      }

      const target = station ?? breach;
      const hold = this.outbreakHold.get(b.id);
      let progress = hold && target && hold.targetId === target.id ? hold.progress : 0;

      if (target && holding) {
        const needed = station ? OUTBREAK_STATION_HOLD_SEC : OUTBREAK_REPAIR_SEC;
        progress += dt / needed;
        if (progress >= 1) {
          progress = 0;
          this.outbreakHold.delete(b.id);
          if (station) this.buyOutbreakStation(b, station);
          else if (breach) this.repairOutbreakBreach(b, breach);
        } else {
          this.outbreakHold.set(b.id, { targetId: target.id, progress });
        }
      } else {
        progress = 0;
        if (hold) this.outbreakHold.delete(b.id);
      }

      if (b.isPlayer && target) {
        if (station) {
          const def = OUTBREAK_STATION_DEFS.find((d) => d.kind === station.kind);
          o.prompt = {
            kind: 'station',
            targetId: station.id,
            label: def ? def.label : station.kind,
            cost: station.cost,
            affordable: o.salvage >= station.cost && station.cooldown <= 0,
            progress,
            detail: station.cooldown > 0 ? `Recharging ${Math.ceil(station.cooldown)}s` : def ? def.detail : '',
          };
        } else if (breach) {
          o.prompt = {
            kind: 'repair',
            targetId: breach.id,
            label: 'REPAIR BARRICADE',
            cost: OUTBREAK_REPAIR_COST,
            affordable: o.salvage >= OUTBREAK_REPAIR_COST,
            progress,
            detail: `${breach.planks}/${breach.maxPlanks} planks`,
          };
        }
      }
    }

    for (const s of o.stations) s.holdProgress = 0;
    const player = this.brawlerById.get('player');
    const ph = player ? this.outbreakHold.get(player.id) : undefined;
    if (ph) {
      const s = o.stations.find((x) => x.id === ph.targetId);
      if (s) s.holdProgress = ph.progress;
    }
  }

  private updateOutbreakDrops(dt: number): void {
    const o = this.state.outbreak;
    if (!o) return;
    const drops = o.supplyDrops;
    const pickupR = BRAWLER_RADIUS + 18;
    const pickupRSq = pickupR * pickupR;
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i];
      d.bobPhase += dt * 4.5;
      d.ttl -= dt;
      if (!d.active || d.ttl <= 0) {
        drops.splice(i, 1);
        continue;
      }
      let picker: BrawlerState | null = null;
      let best = pickupRSq;
      for (const b of this.state.brawlers) {
        if (b.team !== 'blue' || b.isZombie || !b.alive || b.downed || b.jumpAirTimer > 0) continue;
        const dx = b.x - d.x;
        const dy = b.y - d.y;
        const dSq = dx * dx + dy * dy;
        if (dSq <= best) {
          best = dSq;
          picker = b;
        }
      }
      if (picker) {
        drops.splice(i, 1);
        this.applySurge(picker, d);
      }
    }
  }

  private updateOutbreakBreaches(dt: number, liveZombies: number): number {
    const o = this.state.outbreak;
    if (!o) return liveZombies;
    const maxAlive = outbreakMaxAlive(o.round);
    let alive = liveZombies;
    for (let i = 0; i < o.breaches.length; i++) {
      const br = o.breaches[i];
      const queue = this.outbreakBreachQueues[i];
      br.queued = queue.length;
      br.pulse = Math.max(0, br.pulse - dt * 2.5);
      if (queue.length === 0) {
        br.tearProgress = 0;
        continue;
      }
      if (br.planks > 0) {
        const attackers = Math.min(3, queue.length);
        br.tearProgress += (dt * attackers) / OUTBREAK_TEAR_SEC;
        if (br.tearProgress >= 1) {
          br.tearProgress = 0;
          br.planks -= 1;
          br.pulse = 1;
          this.spawnParticles(br.x, br.y, 10, '#f97316', 'square', 160, 7, 0.32);
          this.emitEvent({ type: 'breachTear', x: br.x, y: br.y, team: 'red', value: br.planks });
          if (br.planks === 0) {
            this.emitEvent({ type: 'breachOpen', x: br.x, y: br.y, team: 'red', label: 'BREACH OPEN' });
          }
        }
        continue;
      }
      if (alive >= maxAlive) continue;
      br.spawnCooldown -= dt;
      if (br.spawnCooldown > 0) continue;
      const arch = queue.shift()!;
      this.spawnOutbreakZombie(arch, br);
      alive++;
      br.spawnCooldown = arch === 'boss' ? OUTBREAK_BOSS_SPAWN_SEC : OUTBREAK_BREACH_SPAWN_SEC;
      br.pulse = 1;
    }
    return alive;
  }

  private updateOutbreak(dt: number): void {
    const o = this.state.outbreak;
    if (!o || this.state.config.mode !== 'outbreak' || this.state.phase !== 'playing') return;
    const brawlers = this.state.brawlers;

    for (let i = brawlers.length - 1; i >= 0; i--) {
      const b = brawlers[i];
      if (b.isZombie && !b.alive) {
        brawlers.splice(i, 1);
        this.brawlerById.delete(b.id);
        this.spawnIndexById.delete(b.id);
        this.inputBuffers.delete(b.id);
        this.recentDamagers.delete(b.id);
        this.frenzyZombieIds.delete(b.id);
      }
    }

    o.doubleSalvageTimer = Math.max(0, o.doubleSalvageTimer - dt);
    o.overclockTimer = Math.max(0, o.overclockTimer - dt);
    for (const s of o.stations) s.cooldown = Math.max(0, s.cooldown - dt);

    // Mech Bastion Protocol (same squad perk as Cyber Horde).
    this.mechBastionTimer -= dt;
    if (this.mechBastionTimer <= 0) {
      this.mechBastionTimer = 6.0;
      for (const m of brawlers) {
        if (!m.alive || m.isZombie || m.team !== 'blue' || m.classId !== 'mech') continue;
        const near = this.spatialGrid.queryRadius(m.x, m.y, 5.5 * TILE_SIZE);
        for (const ally of near) {
          if (!ally.alive || ally.team !== 'blue' || ally.isZombie) continue;
          ally.shieldHp = Math.min(2200, ally.shieldHp + 350);
          ally.shieldTimer = Math.max(ally.shieldTimer, 3.5);
          this.spawnPopup(ally.x, ally.y - 24, '+350 SHIELD', 350, 'shield', '#38bdf8');
        }
        this.spawnParticles(m.x, m.y, 12, '#38bdf8', 'ring', 170, 9, 0.35);
      }
    }

    for (const [id, remaining] of this.secondWindTimers) {
      const b = this.brawlerById.get(id);
      if (!b) {
        this.secondWindTimers.delete(id);
        continue;
      }
      const next = remaining - dt;
      if (next > 0) {
        this.secondWindTimers.set(id, next);
        continue;
      }
      this.secondWindTimers.delete(id);
      this.reviveBrawler(b, OUTBREAK_SECOND_WIND_HP_FRACTION, 'SECOND WIND');
    }

    this.updateOutbreakDowned(dt);
    this.updateOutbreakInteraction(dt);
    this.updateOutbreakDrops(dt);

    if (!this.outbreakRoundActive) {
      o.intermissionTimer = Math.max(0, o.intermissionTimer - dt);
      if (o.intermissionTimer <= 0) this.prepareOutbreakRound(o.round + 1);
      this.state.blueScore = o.salvage;
      this.state.redScore = o.round;
      return;
    }

    let liveZombies = 0;
    for (const b of brawlers) {
      if (b.isZombie && b.alive) liveZombies++;
    }
    liveZombies = this.updateOutbreakBreaches(dt, liveZombies);
    let queued = 0;
    for (const q of this.outbreakBreachQueues) queued += q.length;
    o.zombiesRemaining = liveZombies + queued;
    this.state.blueScore = o.salvage;
    this.state.redScore = o.round;

    if (o.zombiesRemaining <= 0) {
      this.outbreakRoundActive = false;
      o.intermissionTimer = OUTBREAK_INTERMISSION_SEC;
      this.emitEvent({ type: 'roundClear', value: o.round, label: `ROUND ${o.round} CLEARED` });
      if (o.roundType === 'frenzy') {
        const c = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
        this.spawnOutbreakDrop(c.x, c.y, 'full_charge');
      }
      // Bot squadmates get a free Rig Mod every fifth round so they keep pace with the player.
      if (o.round % 5 === 0) {
        const order: RigModId[] = ['plating', 'coil'];
        for (const b of brawlers) {
          if (b.isPlayer || b.isZombie || b.team !== 'blue') continue;
          const next = order.find((m) => !b.rigMods.includes(m));
          if (!next || b.rigMods.length >= OUTBREAK_MAX_RIG_MODS) continue;
          b.rigMods.push(next);
          if (next === 'plating') {
            b.maxHp = Math.round(b.maxHp * 1.35);
            b.hp = Math.min(b.maxHp, b.hp + Math.round(b.maxHp * 0.35));
          }
        }
      }
    }
  }

  /** Starts the next Dead Circuit round immediately during an intermission. */
  public skipOutbreakIntermission(): boolean {
    const o = this.state.outbreak;
    if (
      !o ||
      this.state.config.mode !== 'outbreak' ||
      this.state.phase !== 'playing' ||
      this.outbreakRoundActive
    ) {
      return false;
    }
    o.intermissionTimer = 0;
    return true;
  }

  /** Moves AI callouts into the event stream and the six-entry snapshot ring buffer. */
  private drainCallouts(): void {
    const pending = this.state.pendingCallouts;
    if (pending.length === 0) return;
    for (const c of pending) {
      if (!c || typeof c.text !== 'string' || c.text.length === 0) continue;
      this.calloutRing.push(c);
      if (this.calloutRing.length > 6) this.calloutRing.shift();
      this.emitEvent({
        type: 'callout',
        x: c.x,
        y: c.y,
        team: c.team,
        brawlerId: c.brawlerId,
        label: c.text,
      });
    }
    pending.length = 0;
  }

  /** FNV-1a hash of the authoritative state. Equal states hash equal; used by replay tests. */
  public getStateHash(): number {
    const st = this.state;
    let h = 0x811c9dc5;
    h = fnvMixNumber(h, phaseIndex(st.phase));
    h = fnvMixNumber(h, st.elapsed);
    h = fnvMixNumber(h, st.blueScore);
    h = fnvMixNumber(h, st.redScore);
    h = fnvMixNumber(h, this.rngState);
    h = fnvMixNumber(h, st.brawlers.length);
    for (const b of st.brawlers) {
      h = fnvMixNumber(h, b.x);
      h = fnvMixNumber(h, b.y);
      h = fnvMixNumber(h, b.hp);
      h = fnvMixNumber(h, b.ammo);
      h = fnvMixNumber(h, b.superCharge);
      h = fnvMixNumber(h, b.fireCooldown);
      h = fnvMixNumber(h, b.alive ? 1 : 0);
      h = fnvMixNumber(h, b.downed ? 1 : 0);
    }
    h = fnvMixNumber(h, st.projectiles.length);
    for (const p of st.projectiles) {
      h = fnvMixNumber(h, p.x);
      h = fnvMixNumber(h, p.y);
    }
    h = fnvMixNumber(h, st.zones.length);
    for (const z of st.zones) {
      h = fnvMixNumber(h, z.x);
      h = fnvMixNumber(h, z.y);
      h = fnvMixNumber(h, z.elapsed);
    }
    const o = st.outbreak;
    if (o) {
      h = fnvMixNumber(h, o.round);
      h = fnvMixNumber(h, o.salvage);
      h = fnvMixNumber(h, o.zombiesRemaining);
    }
    return h >>> 0;
  }

  private pickHordeAugmentChoices(): HordeAugmentId[] {
    const pool = [...HORDE_AUGMENT_ORDER];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
    return pool.slice(0, 3);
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

      // Mirror Shot: the card flies out (dealing full damage), then returns to its owner
      // and strikes again at 65% damage on the way back.
      if (p.kind === 'mirror_card') {
        const half = p.flightDuration * 0.5;
        const prevElapsed = p.elapsed - dt;
        if (p.elapsed < half) {
          // Outbound leg: hit enemies and bounce early on solid wall
          this.checkProjectileHits(p, owner);
          const wallHit = this.map.raycastSegment(p.prevX, p.prevY, p.x, p.y, false, 6);
          if (wallHit.hit) {
            if (wallHit.tile === 2) {
              this.damageCrateAt(wallHit.col, wallHit.row, p.damage);
            }
            p.x = wallHit.x;
            p.y = wallHit.y;
            p.elapsed = half;
            p.hitIds.length = 0;
          }
        } else {
          if (prevElapsed < half) {
            // Clear hit list once at turnaround so the card can strike again returning
            p.hitIds.length = 0;
          }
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
            for (let j = 0; j < near.length; j++) {
              const t = near[j];
              if (!t.alive || t.team === p.team || t.jumpAirTimer > 0) continue;
              if (p.hitIds.includes(t.id)) continue;
              if (Math.hypot(t.x - p.x, t.y - p.y) > hitR) continue;
              p.hitIds.push(t.id);
              this.applyDamage(t, Math.round(p.damage * 0.65), owner, false);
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

      // Destructible crate destruction for Laser Pierce & Wave Breaker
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
            if (p.destroysCrates) {
              this.destroyCratesInRadius(wallHit.x, wallHit.y, p.radius + 14);
            } else {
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
              this.spawnParticles(wallHit.x, wallHit.y, 6, p.colorHex, 'spark', 140, 5, 0.2);
              p.alive = false;
              this.cleanupProjectileMeta(p.id);
              this.projectilePool.releaseAt(i);
              continue;
            }
          } else {
            this.spawnParticles(wallHit.x, wallHit.y, 6, p.colorHex, 'spark', 140, 5, 0.2);
            p.alive = false;
            this.cleanupProjectileMeta(p.id);
            this.projectilePool.releaseAt(i);
            continue;
          }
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
      if (!target.alive || target.jumpAirTimer > 0) continue;
      if (p.hitIds.includes(target.id)) continue;

      // Forgiving asymmetric hurtbox: incoming enemy shots use a ~7% tighter body radius
      // for crisp clutch dodges, while ally heals keep full radius.
      const baseRadius = target.radius ?? BRAWLER_RADIUS;
      const hurtboxScale = target.team !== p.team ? 0.93 : 1.0;
      const hitR = p.radius + baseRadius * hurtboxScale;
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
            // Medic Nanite Uplink: healing bolts chain +30% splash heal to nearest wounded ally in Horde
            if (this.state.config.mode === 'horde') {
              const nearAllies = this.spatialGrid.queryRadius(target.x, target.y, 4.5 * TILE_SIZE);
              let bestAlly: BrawlerState | null = null;
              let bestRatio = 0.999;
              for (let a = 0; a < nearAllies.length; a++) {
                const ally = nearAllies[a];
                if (!ally.alive || ally.team !== p.team || ally.id === target.id || ally.isZombie) continue;
                const ratio = ally.hp / Math.max(1, ally.maxHp);
                if (ratio < bestRatio) {
                  bestRatio = ratio;
                  bestAlly = ally;
                }
              }
              if (bestAlly) {
                const splashAmt = Math.round(p.healAmount * 0.3);
                this.applyHeal(bestAlly, splashAmt, owner, false);
                this.spawnParticles(bestAlly.x, bestAlly.y, 5, '#22f59a', 'circle', 90, 5, 0.25);
              }
            }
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
        // with an active shield (or Bulwark) cannot be hooked.
        if (p.kind === 'grapple_hook') {
          if (hasActiveShield(target)) {
            this.spawnPopup(target.x, target.y, 'BLOCKED', 0, 'shield', '#93c5fd');
            this.spawnParticles(target.x, target.y, 8, '#93c5fd', 'spark', 170, 6, 0.28);
            p.alive = false;
            return;
          }
          if (p.damage > 0) {
            this.applyDamage(target, p.damage, owner, false);
          }
          if (target.alive && target.spawnShieldTimer <= 0) {
            const pullDist = Math.max(0, Math.hypot(target.x - owner.x, target.y - owner.y) - 36);
            this.pullToward(target, owner.x, owner.y, pullDist);
            target.stunTimer = Math.max(target.stunTimer, 0.5);
            target.attackAnimTimer = 0;
            this.spawnPopup(target.x, target.y, 'HOOKED', 0, 'status', '#22e6ff');
          }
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

        // Hunter Hyper-Pierce Rail: in Horde PvE, railgun pierces up to 3 zombies (100% -> 80% -> 65%)
        const isHordeRailPierce =
          p.kind === 'railgun' &&
          p.pierceTargets &&
          this.state.config.mode === 'horde' &&
          target.isZombie;
        if (isHordeRailPierce) {
          const hitIndex = p.hitIds.length; // already pushed target.id above, so >=1
          const pierceScale = hitIndex <= 1 ? 1.0 : hitIndex === 2 ? 0.8 : 0.65;
          hitDmg = Math.round(hitDmg * pierceScale);
        }

        const res = this.applyDamage(target, hitDmg, owner, isSuper);
        if (isSuper && p.kind === 'laser_pierce' && res.dealt > 0) {
          this.triggerHitStop(0.036);
        }
        if (target.alive && !res.killed) {
          if (p.kind === 'dagger_dash') {
            this.applyPoison(target, owner, 115, 3.0);
          } else if (p.kind === 'venom_shuriken') {
            this.applyPoison(target, owner, 115, 3.0);
          } else if (p.kind === 'medic_bolt') {
            this.applyPoison(target, owner, 75, 3.0);
          } else if (p.kind === 'spotter_slug' && p.radius > 14) {
            // Spotter Rounds: only the primary slug (radius 18) splits into 3 sub-rounds (radius 12).
            this.splitSpotterRounds(p, owner, target);
          } else if (p.kind === 'thermite_charge') {
            this.applyBurn(target, owner, 90, 3.0);
            this.spawnParticles(target.x, target.y, 12, '#facc15', 'circle', 170, 8, 0.35);
          }
        }

        if (isHordeRailPierce && p.hitIds.length >= 3) {
          p.alive = false;
          return;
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
      if (!target.alive || target.team === p.team || target.jumpAirTimer > 0) continue;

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
          (p.kind === 'lob_bomb' || p.kind === 'cluster_bomblet' || p.kind === 'thermite_charge')
        ) {
          this.applyBurn(target, owner, 90, 3.0);
        }
      }
    }

    // Hazard Cryo-Napalm Mix (Horde PvE): bombs leave a 2.5s slowing burn tar puddle (-30% zombie speed)
    if (
      this.state.config.mode === 'horde' &&
      owner &&
      !owner.isZombie &&
      owner.classId === 'hazard' &&
      (p.kind === 'lob_bomb' || p.kind === 'cluster_bomblet')
    ) {
      this.spawnZone({
        ownerId: p.ownerId,
        team: p.team,
        type: 'cryo_napalm',
        x: cx,
        y: cy,
        radius: Math.max(p.aoeRadius, 2.1 * TILE_SIZE),
        duration: 2.5,
        tickInterval: 0.5,
        tickTimer: 0.4,
        damagePerTick: 85,
        slowFactor: 0.3,
        colorHex: '#38bdf8',
        telegraphLabel: 'CRYO-NAPALM',
      });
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
        damagePerTick: 115,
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
          if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
          if (target.spawnShieldTimer > 0) continue;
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
            if (!target.alive || target.jumpAirTimer > 0) continue;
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
          // Proximity Mine: detonates once when an enemy walks into it, damaging all nearby enemies, then cleans up.
          if (!z.triggered && owner) {
            const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
            let hasEnemy = false;
            for (let j = 0; j < affected.length; j++) {
              const target = affected[j];
              if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
              hasEnemy = true;
              break;
            }
            if (hasEnemy) {
              z.triggered = true;
              z.elapsed = z.duration; // Remove immediately on detonation
              for (let j = 0; j < affected.length; j++) {
                const target = affected[j];
                if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
                this.applyDamage(target, z.damagePerTick, owner, false);
              }
              this.spawnParticles(z.x, z.y, 22, z.colorHex, 'ring', 300, 12, 0.5);
              this.addScreenShake(0.35);
              this.emitEvent({ type: 'bomb', x: z.x, y: z.y, team: z.team });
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
            if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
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
              if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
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
            if (!target.alive || target.team !== z.team || target.jumpAirTimer > 0) continue;
            if (target.shieldHp < 1200) {
              target.shieldHp = 1200;
              target.shieldTimer = Math.max(target.shieldTimer, 0.5);
            }
          }
          break;
        }
        case 'gadget_firewall': {
          // Firewall: eats incoming ranged enemy projectiles (does not delete melee sweeps or dashes).
          const projectiles = this.projectilePool.active;
          for (let j = projectiles.length - 1; j >= 0; j--) {
            const proj = projectiles[j];
            if (!proj.alive) continue;
            if (proj.team === z.team) continue;
            if (
              proj.kind === 'grapple_hook' ||
              proj.kind === 'melee_cone' ||
              proj.kind === 'cleave_arc' ||
              proj.kind === 'dagger_slash' ||
              proj.kind === 'jester_slash' ||
              proj.kind === 'dagger_dash'
            ) {
              continue;
            }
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
        } else if (z.type === 'boss_slam_telegraph' && !z.triggered) {
          z.triggered = true;
          const affected = this.spatialGrid.queryRadius(z.x, z.y, z.radius);
          for (let j = 0; j < affected.length; j++) {
            const target = affected[j];
            if (!target.alive || target.team === z.team || target.jumpAirTimer > 0) continue;
            if (owner) {
              // Boss slam is direct hazard damage (avoid double-scaling in applyDamage)
              this.applyDamage(target, Math.round(z.damagePerTick / 0.82), owner, true);
            }
            if (target.alive) {
              this.applyKnockback(target, z.x, z.y, 110);
            }
          }
          this.destroyCratesInRadius(z.x, z.y, z.radius * 0.75);
          this.spawnParticles(z.x, z.y, 28, z.colorHex, 'ring', 320, 14, 0.48);
          this.addScreenShake(0.45);
          this.emitEvent({
            type: 'bossSlam',
            x: z.x,
            y: z.y,
            team: 'red',
            classId: 'mech',
          });
        }
        this.zonePool.releaseAt(i);
      }
    }
  }

  private updateCores(dt: number): void {
    if (this.state.config.mode !== 'core_grab') return;

    // Escalating central Energy Core spawn (6.5s -> 5.2s -> 4.2s late game to reduce stalemates)
    if (!this.coreHyperSurgeEmitted && this.state.elapsed >= 105) {
      this.coreHyperSurgeEmitted = true;
      const center = this.map.getCentralCoreWorldPos();
      this.emitEvent({
        type: 'hyperSurge',
        x: center.x,
        y: center.y,
        label: 'HYPER SURGE — RAPID CORES!',
      });
    }
    this.state.coreSpawnTimer -= dt;
    if (this.state.coreSpawnTimer <= 0) {
      this.state.coreSpawnTimer =
        this.state.elapsed >= 105
          ? CORE_SPAWN_INTERVAL_LATE
          : this.state.elapsed >= 60
            ? CORE_SPAWN_INTERVAL_MID
            : CORE_SPAWN_INTERVAL_EARLY;
      let centralCount = 0;
      for (let i = 0; i < this.state.cores.length; i++) {
        const c = this.state.cores[i];
        if (c.active && c.origin === 'central') centralCount++;
      }
      if (centralCount < 10) {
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
        if (!b.alive || b.jumpAirTimer > 0) continue;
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
        collector.objectiveScore += 20;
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
          brawlerId: collector.id,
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

    // Cyber Control (KOTH) mode
    if (this.state.config.mode === 'control') {
      const cz = this.state.controlZone;
      if (!cz) return;
      if (cz.blueProgress >= 100 && !cz.contested) {
        this.finishMatch('blue', 'Blue Team captured Cyber Control (100%)');
        return;
      }
      if (cz.redProgress >= 100 && !cz.contested) {
        this.finishMatch('red', 'Red Team captured Cyber Control (100%)');
        return;
      }
      if (
        this.state.matchTimeRemaining <= 0 &&
        (!cz.overtime || this.controlOvertimeTimer >= CONTROL_OVERTIME_MAX_SEC)
      ) {
        if (cz.blueProgress > cz.redProgress) {
          this.finishMatch('blue', 'Highest Control Progress at Time Limit');
        } else if (cz.redProgress > cz.blueProgress) {
          this.finishMatch('red', 'Highest Control Progress at Time Limit');
        } else {
          this.finishMatch('draw', 'Tied Control Progress at Time Limit');
        }
      }
      return;
    }

    // Dead Circuit: endless survival ends only on a squad wipe (or the safety clock).
    if (this.state.config.mode === 'outbreak') {
      const o = this.state.outbreak;
      let standing = 0;
      for (let i = 0; i < this.state.brawlers.length; i++) {
        const b = this.state.brawlers[i];
        if (b.team !== 'blue' || b.isZombie) continue;
        if ((b.alive && !b.downed) || this.secondWindTimers.has(b.id)) standing++;
      }
      const round = o?.round ?? 1;
      if (standing === 0) {
        if (o) o.squadWiped = true;
        this.emitEvent({ type: 'squadWipe', label: `SQUAD WIPED ON ROUND ${round}` });
        this.finishMatch('red', `Squad wiped on Round ${round}`);
        return;
      }
      if (this.state.matchTimeRemaining <= 0) {
        this.finishMatch('draw', `Run ended after ${round} rounds`);
      }
      return;
    }

    // Horde PvE Cyber-Zombies mode
    if (this.state.config.mode === 'horde') {
      let blueAlive = 0;
      for (let i = 0; i < this.state.brawlers.length; i++) {
        const b = this.state.brawlers[i];
        if (b.team === 'blue' && b.alive) blueAlive++;
      }
      if (blueAlive === 0) {
        const wave = this.state.horde?.wave ?? 1;
        this.finishMatch('red', `Squad wiped out on Wave ${wave}`);
        return;
      }
      if (this.state.matchTimeRemaining <= 0) {
        const wave = this.state.horde?.wave ?? 1;
        this.finishMatch('red', `Time expired on Wave ${wave}`);
      }
      return;
    }

    // Star-Bounty mode
    if (this.state.blueScore >= this.state.winBountyScore) {
      this.finishMatch('blue', `Blue Team reached ${this.state.winBountyScore} Bounty Stars`);
      return;
    }
    if (this.state.redScore >= this.state.winBountyScore) {
      this.finishMatch('red', `Red Team reached ${this.state.winBountyScore} Bounty Stars`);
      return;
    }
    if (this.state.matchTimeRemaining <= 0) {
      if (this.state.blueScore > this.state.redScore) {
        this.finishMatch('blue', 'Highest Bounty Stars at Time Limit');
      } else if (this.state.redScore > this.state.blueScore) {
        this.finishMatch('red', 'Highest Bounty Stars at Time Limit');
      } else {
        this.finishMatch('draw', 'Tied Bounty Stars at Time Limit');
      }
    }
  }

  private finishMatch(winner: TeamId | 'draw', reason: string): void {
    this.state.phase = 'gameover';
    this.state.winner = winner;
    this.state.endReason = reason;
    this.state.hitStopTimer = 0;
    if (this.killThisStep && !this.finalKillEmitted) {
      this.finalKillEmitted = true;
      this.emitEvent({
        type: 'finalKill',
        x: this.lastKillX,
        y: this.lastKillY,
        team: winner === 'draw' ? undefined : winner,
      });
    }
    this.refreshMatchStats();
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
    rawAmount: number,
    attacker: BrawlerState,
    isSuper = false,
    popupColorOverride?: string
  ): { dealt: number; killed: boolean } {
    if (
      !target.alive ||
      target.downed ||
      !Number.isFinite(rawAmount) ||
      rawAmount <= 0 ||
      target.jumpAirTimer > 0
    ) {
      return { dealt: 0, killed: false };
    }
    if (target.spawnShieldTimer > 0 && target.spawnProtectTimer > 0) {
      this.spawnParticles(target.x, target.y, 4, '#67e8f9', 'spark', 95, 4, 0.18);
      return { dealt: 0, killed: false };
    }

    let amount = rawAmount;
    // Overcharge buff: +20% damage dealt
    if (attacker.overchargeTimer > 0) {
      amount *= OVERCHARGE_DMG_MULT;
    }
    // Horde PvE Augments & Jester Jackpot Rig
    let jackpotCrit = false;
    if (isPveMode(this.state.config.mode) && !attacker.isZombie && target.isZombie) {
      const ovc = countAugment(attacker, 'overclock');
      if (ovc > 0) amount *= 1 + 0.18 * ovc;
      if (isSuper) {
        const cap = countAugment(attacker, 'capacitor');
        if (cap > 0) amount *= 1 + 0.2 * cap;
      }
      if (attacker.classId === 'jester' && Math.random() < 0.25) {
        amount *= 1.45;
        jackpotCrit = true;
      }
    }
    // Horde zombie damage scaling so Easy/Normal/Hard & Solo/Duo/Trio feel meaningfully fair
    if (attacker.isZombie) {
      const diffScale =
        this.state.config.difficulty === 'easy'
          ? 0.78
          : this.state.config.difficulty === 'hard'
            ? 1.56
            : 1.22;
      const teamDmgScale =
        this.state.config.teamSize === 1
          ? 0.55
          : this.state.config.teamSize === 2
            ? 0.75
            : 1.0;
      const archMult =
        attacker.zombieArchetype === 'boss'
          ? 0.82
          : attacker.zombieArchetype === 'brute'
            ? 0.62
            : attacker.zombieArchetype === 'spitter'
              ? 0.56
              : 0.48;
      amount *= archMult * diffScale * teamDmgScale;
    }
    // Dead Circuit Surge: Overclock doubles damage against zombies.
    const outbreakNow = this.state.outbreak;
    if (outbreakNow && outbreakNow.overclockTimer > 0 && !attacker.isZombie && target.isZombie) {
      amount *= 2;
    }
    amount = Math.round(amount);
    if (amount <= 0) {
      return { dealt: 0, killed: false };
    }

    // ---- Red Circuit (Cyber-Medic) ---------------------------------------
    // While the gadget is active, hits on enemies heal your most wounded ally
    // for 100% of bolt damage while still dealing 50% chip damage to the foe.
    if (
      attacker.gadgetId === 'medic_redgun' &&
      attacker.gadget.active &&
      target.team !== attacker.team
    ) {
      const beneficiary = this.findRedCircuitTarget(attacker);
      if (beneficiary) {
        this.applyHeal(beneficiary, amount, attacker, false);
        this.spawnParticles(target.x, target.y, 7, '#ef4444', 'spark', 150, 6, 0.25);
        amount = Math.round(amount * 0.6);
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

    // Damage Bank: 45% damage reduction while banking, and 55% of the
    // premitigated damage is stored for later discharge.
    if (target.gadgetId === 'mech_damagebank' && target.gadget.active) {
      const stored = amount * 0.55;
      target.gadget.charge = Math.min(3500, target.gadget.charge + stored);
      remaining = amount * 0.55;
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
    if (
      outbreakNow &&
      !attacker.isZombie &&
      attacker.team === 'blue' &&
      target.isZombie &&
      totalDealt > 0
    ) {
      this.awardSalvage(OUTBREAK_HIT_SALVAGE, target.x, target.y);
    }

    target.outOfCombatTimer = 0;
    target.isRegenerating = false;
    target.hitFlashTimer = 0.18;
    target.revealedTimer = Math.max(target.revealedTimer ?? 0, 1.0);
    target.lastDamagedBy = attacker.id;

    if (attacker.team !== target.team && totalDealt > 0) {
      let dmgMap = this.recentDamagers.get(target.id);
      if (!dmgMap) {
        dmgMap = new Map();
        this.recentDamagers.set(target.id, dmgMap);
      }
      dmgMap.set(attacker.id, this.state.elapsed);
    }

    attacker.damageDealt += totalDealt;

    if (!isSuper && totalDealt > 0) {
      const superCost = CLASSES[attacker.classId].superCostDmg;
      const modeMult = this.state.config.mode === 'bounty' ? 1.15 : 1.0;
      const zombieMult = attacker.zombieArchetype === 'boss' ? 1.45 : 1.0;
      const cap =
        this.state.config.mode === 'horde' && !attacker.isZombie
          ? countAugment(attacker, 'capacitor')
          : 0;
      const capMult = cap > 0 ? 1 + 0.25 * cap : 1.0;
      attacker.superCharge = Math.min(
        1,
        attacker.superCharge + (totalDealt * modeMult * zombieMult * capMult) / superCost
      );
    }

    if (hpDamage > 0) {
      const isSniperCrit = attacker.classId === 'hunter' && hpDamage >= 1350;
      const kind: PopupKind = hpDamage >= 1350 || jackpotCrit ? 'crit' : 'damage';
      const color =
        popupColorOverride ?? (kind === 'crit' ? '#fde047' : '#ff4d6d');
      const label = jackpotCrit
        ? `JACKPOT -${Math.round(hpDamage)}`
        : `-${Math.round(hpDamage)}`;
      this.spawnPopup(target.x, target.y, label, hpDamage, kind, color);
      if (isSniperCrit) {
        this.triggerHitStop(0.028);
      }
    } else if (absorbed > 0) {
      this.spawnPopup(target.x, target.y, `SHIELD -${Math.round(absorbed)}`, absorbed, 'shield', '#93c5fd');
    }

    // Horde PvE Lifesteal (Brawler Siphon Fists 14% melee + Nano-Vampiric 10%/stack)
    if (
      this.state.config.mode === 'horde' &&
      !attacker.isZombie &&
      target.isZombie &&
      totalDealt > 0 &&
      attacker.alive
    ) {
      let stealPct = 0;
      if (attacker.classId === 'brawler' && !isSuper) {
        stealPct += 0.14;
      }
      const vamp = countAugment(attacker, 'vampiric');
      if (vamp > 0) {
        stealPct += 0.1 * vamp;
      }
      if (stealPct > 0 && attacker.hp < attacker.maxHp) {
        const healAmt = Math.round(totalDealt * stealPct);
        if (healAmt > 0) {
          this.applyHeal(attacker, healAmt, attacker, false);
        }
      }
    }

    this.emitEvent({
      type: 'hit',
      x: target.x,
      y: target.y,
      classId: attacker.classId,
      team: target.team,
      value: totalDealt,
      brawlerId: target.id,
    });

    // Horde PvE reactive Cyber-Mods (guarded against recursive triggers)
    if (this.state.config.mode === 'horde' && !this.applyingThornsOrArc) {
      // Mech Bastion Protocol: reflect 25% melee damage back to close-range zombies
      if (
        target.classId === 'mech' &&
        !target.isZombie &&
        attacker.isZombie &&
        attacker.alive
      ) {
        const dist = Math.hypot(attacker.x - target.x, attacker.y - target.y);
        if (dist <= 3.2 * TILE_SIZE || attacker.zombieArchetype !== 'spitter') {
          const reflectDmg = Math.max(40, Math.round(rawAmount * 0.25));
          this.applyingThornsOrArc = true;
          this.applyDamage(attacker, reflectDmg, target, true, '#38bdf8');
          this.applyingThornsOrArc = false;
          this.spawnPopup(target.x, target.y - 26, 'THORNS', reflectDmg, 'shield', '#38bdf8');
          this.emitEvent({
            type: 'thorns',
            x: target.x,
            y: target.y,
            team: 'blue',
            classId: 'mech',
            brawlerId: target.id,
          });
        }
      }

      // Glitcher Arc Cascade: chain EMP lightning (35% dmg + brief stun/slow) to up to 2 nearby zombies
      if (
        attacker.classId === 'glitcher' &&
        !attacker.isZombie &&
        target.isZombie &&
        totalDealt > 0
      ) {
        const cap = countAugment(attacker, 'capacitor');
        const arcScale = 0.35 * (1 + 0.2 * cap);
        const arcDmg = Math.max(60, Math.round(totalDealt * arcScale));
        const nearbyZ = this.spatialGrid.queryRadius(target.x, target.y, 3.0 * TILE_SIZE);
        let bounced = 0;
        this.applyingThornsOrArc = true;
        for (let k = 0; k < nearbyZ.length && bounced < 2; k++) {
          const arcTarget = nearbyZ[k];
          if (!arcTarget.alive || !arcTarget.isZombie || arcTarget.id === target.id) continue;
          bounced++;
          this.applyDamage(arcTarget, arcDmg, attacker, true, '#a3e635');
          if (arcTarget.alive) {
            arcTarget.stunTimer = Math.max(arcTarget.stunTimer, 0.25);
          }
          this.emitEvent({
            type: 'chainLightning',
            x: target.x,
            y: target.y,
            targetX: arcTarget.x,
            targetY: arcTarget.y,
            team: 'blue',
            classId: 'glitcher',
            brawlerId: attacker.id,
          });
        }
        this.applyingThornsOrArc = false;
      }
    }

    if (target.hp <= 0) {
      // Solo Horde Phoenix Core: consume 1 charge to prevent lethal death, EMP stun+knockback zombies, restore 65% HP + 2.5s shield
      if (
        this.state.config.mode === 'horde' &&
        !target.isZombie &&
        target.phoenixCharges > 0
      ) {
        target.phoenixCharges -= 1;
        target.hp = Math.max(1, Math.round(target.maxHp * 0.65));
        target.spawnShieldTimer = 2.5;
        target.spawnProtectTimer = 2.5;
        target.shieldHp = Math.max(target.shieldHp, Math.round(target.maxHp * 0.35));
        target.shieldTimer = Math.max(target.shieldTimer, 2.5);
        target.burnTimer = 0;
        target.poisonTimer = 0;
        target.stunTimer = 0;

        const empRadius = 4.5 * TILE_SIZE;
        const nearby = this.spatialGrid.queryRadius(target.x, target.y, empRadius);
        for (let k = 0; k < nearby.length; k++) {
          const z = nearby[k];
          if (!z.alive || z.team === target.team || z.jumpAirTimer > 0) continue;
          z.stunTimer = Math.max(z.stunTimer, 1.2);
          this.applyKnockback(z, target.x, target.y, 145);
        }

        this.spawnPopup(target.x, target.y - 34, 'PHOENIX REBOOT!', 0, 'status', '#fbbf24');
        this.spawnParticles(target.x, target.y, 32, '#fbbf24', 'ring', 320, 14, 0.52);
        this.addScreenShake(0.45);
        this.triggerHitStop(0.044);
        this.emitEvent({
          type: 'phoenixRevive',
          x: target.x,
          y: target.y,
          classId: target.classId,
          team: target.team,
          label: 'PHOENIX REBOOT!',
          brawlerId: target.id,
        });
        return { dealt: totalDealt, killed: false };
      }

      // Dead Circuit: squad members go down instead of dying, so a teammate can revive them.
      if (this.state.config.mode === 'outbreak' && !target.isZombie) {
        if (target.secondWindCharges > 0) {
          target.secondWindCharges -= 1;
          target.rigMods = target.rigMods.filter((m) => m !== 'secondwind');
          this.secondWindTimers.set(target.id, OUTBREAK_SECOND_WIND_SEC);
        }
        this.enterDowned(target, attacker);
        return { dealt: totalDealt, killed: false };
      }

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
    victim.killStreak = 0;
    victim.multiKillCount = 0;
    victim.multiKillTimer = 0;
    victim.respawnTimer =
      this.state.config.mode === 'bounty'
        ? RESPAWN_DELAY_BOUNTY
        : this.state.config.mode === 'horde'
          ? RESPAWN_DELAY_HORDE
          : RESPAWN_DELAY_SEC;
    victim.dashTimer = 0;
    victim.jumpAirTimer = 0;
    victim.jumpDuration = 0;
    victim.overchargeTimer = 0;
    victim.vx = 0;
    victim.vy = 0;
    victim.stunTimer = 0;
    victim.invisTimer = 0;
    victim.shieldTimer = 0;
    victim.shieldHp = 0;
    victim.speedBuffTimer = 0;
    victim.spawnShieldTimer = 0;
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
    victim.jesterBoxState.active = false;
    victim.jesterBoxState.telegraphTimer = 0;
    victim.jesterBoxTelegraph = '';
    victim.gadget.active = false;
    victim.gadget.activeTimer = 0;
    victim.gadget.charge = 0;
    victim.gadget.charge2 = 0;
    victim.visibleToEnemy = false;

    const buf = this.inputBuffers.get(victim.id);
    if (buf) resetInputBuffer(buf);

    // Award assists to teammates who damaged victim recently
    const damagers = this.recentDamagers.get(victim.id);
    if (damagers) {
      const now = this.state.elapsed;
      damagers.forEach((hitTime, attackerId) => {
        if (attackerId === killer.id) return;
        if (now - hitTime > ASSIST_WINDOW_SEC) return;
        const ally = this.brawlerById.get(attackerId);
        if (ally && ally.team === killer.team && !ally.isZombie) {
          ally.assists += 1;
        }
      });
      damagers.clear();
    }

    if (killer.id !== victim.id && killer.team !== victim.team) {
      killer.kills += 1;
      killer.killStreak += 1;

      if (killer.multiKillTimer > 0) {
        killer.multiKillCount += 1;
      } else {
        killer.multiKillCount = 1;
      }
      killer.multiKillTimer = MULTIKILL_WINDOW_SEC;

      // Multikill & streak callout events
      let callout: string | null = null;
      if (killer.multiKillCount === 2) callout = 'DOUBLE KILL';
      else if (killer.multiKillCount === 3) callout = 'TRIPLE KILL';
      else if (killer.multiKillCount === 4) callout = 'QUADRA KILL';
      else if (killer.multiKillCount >= 5) callout = 'RAMPAGE';
      else if (killer.killStreak === 3) callout = 'KILLING SPREE';
      else if (killer.killStreak === 5) callout = 'UNSTOPPABLE';
      else if (killer.killStreak === 7) callout = 'GODLIKE';

      if (callout && !killer.isZombie) {
        this.emitEvent({
          type: 'multikill',
          x: victim.x,
          y: victim.y,
          classId: killer.classId,
          team: killer.team,
          value: killer.multiKillCount >= 2 ? killer.multiKillCount : killer.killStreak,
          label: `${killer.name}: ${callout}`,
          brawlerId: killer.id,
        });
      }
    }

    // Star-Bounty scoring: award victim's bountyValue (2..7), escalate killer (+1 up to 7), reset victim to 2
    if (this.state.config.mode === 'bounty') {
      const stars = Math.max(2, Math.min(7, victim.bountyValue));
      if (killer.team === 'blue') this.state.blueScore += stars;
      else this.state.redScore += stars;
      killer.bountyValue = Math.min(7, killer.bountyValue + 1);
      killer.objectiveScore += stars * 10;
      victim.bountyValue = 2;
      this.spawnPopup(victim.x, victim.y - 30, `+${stars} ★`, stars, 'core', '#fde047');
      if (stars >= 4) {
        this.emitEvent({
          type: 'bountyClaimed',
          x: victim.x,
          y: victim.y,
          classId: killer.classId,
          team: killer.team,
          value: stars,
          label: `BOUNTY CLAIMED +${stars}★`,
          brawlerId: killer.id,
        });
      }
    }

    // Drop held Energy Cores on death in Core Grab mode
    if (this.state.config.mode === 'core_grab' && victim.coresHeld > 0) {
      const count = victim.coresHeld;
      killer.objectiveScore += 10 + count * 5;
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

    this.killThisStep = true;
    this.lastKillX = victim.x;
    this.lastKillY = victim.y;

    // Dead Circuit: Salvage for the kill and Surge-drop progress.
    if (this.state.config.mode === 'outbreak' && victim.isZombie) {
      const o = this.state.outbreak;
      if (o) {
        const base =
          victim.zombieArchetype === 'boss'
            ? OUTBREAK_BOSS_SALVAGE
            : victim.zombieArchetype === 'brute'
              ? OUTBREAK_BRUTE_SALVAGE
              : OUTBREAK_KILL_SALVAGE;
        this.awardSalvage(base, victim.x, victim.y);
        if (!this.suppressSurgeCount) {
          o.killsSinceSurge += 1;
          const isBoss = victim.zombieArchetype === 'boss';
          const due = o.killsSinceSurge >= OUTBREAK_SURGE_EVERY_KILLS && this.rng() < 0.5;
          if (isBoss || due || o.killsSinceSurge >= o.surgePityAt) {
            o.killsSinceSurge = 0;
            const kind: SurgeKind = isBoss
              ? 'full_charge'
              : OUTBREAK_SURGE_KINDS[Math.floor(this.rng() * OUTBREAK_SURGE_KINDS.length)];
            this.spawnOutbreakDrop(victim.x, victim.y, kind);
          }
        }
      }
    }

    // Horde PvE scoring, Cyber-Mod kill triggers & supply drops
    if (this.state.config.mode === 'horde' && victim.isZombie) {
      const pts =
        victim.zombieArchetype === 'boss'
          ? 1000
          : victim.zombieArchetype === 'brute'
            ? 250
            : victim.zombieArchetype === 'spitter'
              ? 150
              : 100;
      if (this.state.horde) {
        this.state.horde.score += pts;
        this.state.blueScore = this.state.horde.score;
        if (victim.zombieArchetype === 'boss') {
          this.state.horde.bossActive = false;
          this.state.horde.bossHp = 0;
          this.state.horde.bossEnraged = false;
        }
        // Brutes & Bosses drop glowing Supply Drops (Jester Jackpot Rig doubles drop chance!)
        const isJackpot = !killer.isZombie && killer.classId === 'jester';
        const dropMult = isJackpot ? 2 : 1;
        const shouldDrop =
          victim.zombieArchetype === 'boss' ||
          victim.zombieArchetype === 'brute' ||
          (victim.zombieArchetype === 'spitter' && Math.random() < 0.2 * dropMult) ||
          (isJackpot && victim.zombieArchetype === 'runner' && Math.random() < 0.12);
        if (shouldDrop && this.state.horde.supplyDrops.length < 6) {
          const kind: SupplyDropKind =
            victim.zombieArchetype === 'boss' || Math.random() < 0.4
              ? 'overcharge'
              : 'medkit';
          const drop: SupplyDropState = {
            id: this.nextEntityId('drop'),
            kind,
            x: victim.x,
            y: victim.y,
            radius: 22,
            active: true,
            bobPhase: Math.random() * Math.PI * 2,
            ttl: 20,
          };
          this.state.horde.supplyDrops.push(drop);
        }
      }
      if (!killer.isZombie && killer.alive) {
        // Assassin Phantom Reset: refund +1.5 ammo, trim Flash CD 25%, +1.5s speed buff
        if (killer.classId === 'assassin') {
          killer.ammo = Math.min(killer.maxAmmo, killer.ammo + 1.5);
          killer.flashCooldown *= 0.75;
          killer.speedBuffTimer = Math.max(killer.speedBuffTimer, 1.5);
          this.spawnPopup(killer.x, killer.y - 30, 'PHANTOM RESET', 0, 'status', '#c084fc');
        }
        // Nano-Vampiric Augment: +350 HP per stack on zombie kill
        const vamp = countAugment(killer, 'vampiric');
        if (vamp > 0 && killer.hp < killer.maxHp) {
          this.applyHeal(killer, 350 * vamp, killer, false);
        }
      }
      killer.objectiveScore += Math.round(pts * 0.15);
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
      victim.zombieArchetype === 'boss' ? 36 : 20,
      CLASSES[victim.classId].colorHex,
      'spark',
      240,
      9,
      0.45
    );
    this.addScreenShake(victim.zombieArchetype === 'boss' ? 0.5 : 0.25);
    this.triggerHitStop(killer.multiKillCount >= 2 || victim.zombieArchetype === 'boss' ? 0.044 : 0.036);
    this.emitEvent({
      type: 'kill',
      x: victim.x,
      y: victim.y,
      classId: killer.classId,
      team: killer.team,
      brawlerId: killer.id,
    });
  }

  public applyHeal(
    target: BrawlerState,
    amount: number,
    healer: BrawlerState,
    chargeSuper = false
  ): number {
    if (!target.alive || !Number.isFinite(amount) || amount <= 0) return 0;
    const missing = target.maxHp - target.hp;
    const actual = Math.min(missing, amount);
    if (actual <= 0) return 0;

    target.hp += actual;
    healer.healingDone += Math.round(actual);
    if (chargeSuper) {
      const superCost = CLASSES[healer.classId].superCostDmg;
      const modeMult = this.state.config.mode === 'bounty' ? 1.15 : 1.0;
      healer.superCharge = Math.min(1, healer.superCharge + (actual * modeMult) / superCost);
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
      const sub = this.spawnProjectile({
        ownerId: owner.id,
        team: owner.team,
        classId: owner.classId,
        kind: 'spotter_slug',
        x: impact.x,
        y: impact.y,
        vx: Math.cos(angle) * 620,
        vy: Math.sin(angle) * 620,
        angle,
        radius: 11,
        damage: Math.round(p.damage * 0.36),
        speed: 620,
        maxRange: 4.5 * TILE_SIZE,
        flightDuration: (4.5 * TILE_SIZE) / 620,
        colorHex: p.colorHex,
      });
      // Prevent sub-rounds from immediately re-hitting the primary impact target
      sub.hitIds.push(impact.id);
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
   * Drags/shoves a target toward a point cleanly (can cross 1-tile walls,
   * while clamping to arena bounds and resolving out of solid tiles so units never clip into walls).
   */
  public pullToward(
    target: BrawlerState,
    targetX: number,
    targetY: number,
    distancePx: number
  ): void {
    if (!target.alive || target.spawnShieldTimer > 0 || target.jumpAirTimer > 0) return;
    if (!Number.isFinite(targetX) || !Number.isFinite(targetY) || !Number.isFinite(distancePx)) {
      return;
    }
    const dx = targetX - target.x;
    const dy = targetY - target.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return;
    const step = Math.min(dist, Math.max(0, distancePx));
    const pad = (target.radius ?? BRAWLER_RADIUS) + 2;
    const destX = Math.max(pad, Math.min(WORLD_WIDTH - pad, target.x + (dx / dist) * step));
    const destY = Math.max(pad, Math.min(WORLD_HEIGHT - pad, target.y + (dy / dist) * step));
    const radius = target.radius ?? BRAWLER_RADIUS;

    // Resolve cleanly against walls/crates; if landing inside a solid tile, step back toward start until walkable
    const col = Math.max(0, Math.min(GRID_WIDTH - 1, Math.floor(destX / TILE_SIZE)));
    const row = Math.max(0, Math.min(GRID_HEIGHT - 1, Math.floor(destY / TILE_SIZE)));
    const tile = this.map.grid[row]?.[col];
    if (tile === 1 || tile === 2) {
      let safeX = target.x;
      let safeY = target.y;
      const samples = 6;
      for (let s = 1; s <= samples; s++) {
        const t = s / samples;
        const sx = target.x + (destX - target.x) * t;
        const sy = target.y + (destY - target.y) * t;
        const sc = Math.max(0, Math.min(GRID_WIDTH - 1, Math.floor(sx / TILE_SIZE)));
        const sr = Math.max(0, Math.min(GRID_HEIGHT - 1, Math.floor(sy / TILE_SIZE)));
        const st = this.map.grid[sr]?.[sc];
        if (st !== 1 && st !== 2) {
          safeX = sx;
          safeY = sy;
        }
      }
      const resolved = this.map.resolveCircleMovement(safeX, safeY, radius);
      target.x = resolved.x;
      target.y = resolved.y;
      return;
    }

    const resolved = this.map.resolveCircleMovement(destX, destY, radius);
    target.x = resolved.x;
    target.y = resolved.y;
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
    if (!Number.isFinite(amount)) return;
    this.state.screenShake = Math.min(1.0, this.state.screenShake + amount);
  }

  public triggerHitStop(durationSec: number): void {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    if (this.hitStopCooldown > 0) return;
    const clamped = Math.min(0.048, durationSec);
    if (clamped > this.state.hitStopTimer) {
      this.state.hitStopTimer = clamped;
      this.hitStopCooldown = 0.16;
      this.emitEvent({ type: 'hitstop', value: clamped });
    }
  }

  public getSnapshot(): SimulationSnapshot {
    this.syncSnapshot();
    return this.snapshot;
  }

  private buildSnapshotRef(): SimulationSnapshot {
    const player = this.brawlerById.get('player') ?? null;
    return {
      mode: this.state.config.mode,
      mapId: this.state.mapId,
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
      jumpPads: this.state.jumpPads,
      overchargeNodes: this.state.overchargeNodes,
      controlZone: this.state.controlZone,
      horde: this.state.horde,
      outbreak: this.state.outbreak,
      callouts: this.calloutRing,
      popups: this.state.popups,
      particles: this.state.particles,
      killFeed: this.state.killFeed,
      grid: this.state.grid,
      crateRespawns: this.state.crateRespawns,
      screenShake: this.state.screenShake,
      hitStopTimer: this.state.hitStopTimer,
      mvpId: this.state.mvpId,
      matchStats: this.state.matchStats,
    };
  }

  private syncSnapshot(): void {
    const s = this.snapshot;
    s.mode = this.state.config.mode;
    s.mapId = this.state.mapId;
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
    s.jumpPads = this.state.jumpPads;
    s.overchargeNodes = this.state.overchargeNodes;
    s.controlZone = this.state.controlZone;
    s.horde = this.state.horde;
    s.outbreak = this.state.outbreak;
    s.callouts = this.calloutRing;
    s.popups = this.state.popups;
    s.particles = this.state.particles;
    s.killFeed = this.state.killFeed;
    s.grid = this.state.grid;
    s.crateRespawns = this.state.crateRespawns;
    s.screenShake = this.state.screenShake;
    s.hitStopTimer = this.state.hitStopTimer;
    s.mvpId = this.state.mvpId;
    s.matchStats = this.state.matchStats;
  }
}
