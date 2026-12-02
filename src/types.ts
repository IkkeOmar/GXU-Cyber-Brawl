export type ClassId =
  | 'brawler'
  | 'mech'
  | 'medic'
  | 'assassin'
  | 'hunter'
  | 'hazard'
  | 'jester'
  | 'glitcher';

export type TeamId = 'blue' | 'red';
export type MapId = 'cavern' | 'void' | 'foundry' | 'nexus';
export type GameMode = 'core_grab' | 'bounty';
export type BotDifficulty = 'easy' | 'normal' | 'hard';
export type BotComp = 'balanced' | 'random';
export type TeamSize = 1 | 2 | 3;

/**
 * Every gadget in the game. Each class owns exactly three; a player equips
 * one per match (see GADGETS_BY_CLASS in src/data/gadgets.ts).
 */
export type GadgetId =
  // Fighter / Cyber-Brawler
  | 'brawler_grapple'
  | 'brawler_wavebreak'
  | 'brawler_adrenaline'
  // Tank / Defender Mech
  | 'mech_bulwark'
  | 'mech_damagebank'
  | 'mech_taunt'
  // Support / Cyber-Medic
  | 'medic_globalheal'
  | 'medic_redgun'
  | 'medic_nanobarrier'
  // Rogue / Neon Assassin
  | 'assassin_dashfrenzy'
  | 'assassin_poisonfrenzy'
  | 'assassin_toxicflask'
  // Sniper / Cyber-Hunter
  | 'hunter_mines'
  | 'hunter_scope'
  | 'hunter_spotter'
  // AOE Bomber / Hazard
  | 'hazard_concussion'
  | 'hazard_burnmode'
  | 'hazard_thermite'
  // Trickster / Jester
  | 'jester_luckydraw'
  | 'jester_mirrorshot'
  | 'jester_twinchaos'
  // Disruptor / Glitcher
  | 'glitcher_systemcrash'
  | 'glitcher_datawipe'
  | 'glitcher_firewall';

/**
 * Runtime state of the equipped gadget on a single brawler.
 * Kept flat (not per-gadget unions) so the renderer and AI can read any
 * field without narrowing.
 */
export interface GadgetState {
  /** Cooldown remaining, in seconds. 0 = ready. */
  cooldown: number;
  /** Duration of the gadget's active effect, in seconds. */
  activeTimer: number;
  /** Generic effect magnitude used by several gadgets (e.g. stored damage). */
  charge: number;
  /** Secondary magnitude (e.g. the mechanic's secondary value). */
  charge2: number;
  /** Mines / ammo-like charges remaining (Sniper gadget 1). */
  charges: number;
  /** Seconds until the next charge regenerates (Sniper gadget 1). */
  chargeRegen: number;
  /** Direction the gadget is currently pointing (radians), if applicable. */
  aimAngle: number;
  /** Whether the gadget's active effect is currently running. */
  active: boolean;
}

/**
 * Tile encoding for the 21x33 arena grid:
 * 0 = walkable floor
 * 1 = indestructible wall (blocks movement & non-lobbed projectiles)
 * 2 = destructible crate (blocks movement & non-lobbed projectiles, breakable)
 * 3 = hiding bush (walkable, grants stealth to units inside until firing/damaged/revealed)
 * 4 = central objective core spawner tile
 */
export type TileType = 0 | 1 | 2 | 3 | 4;

export interface Vec2 {
  x: number;
  y: number;
}

export type AimType =
  | 'cone'
  | 'cleave'
  | 'bolt'
  | 'dash'
  | 'railgun'
  | 'lob'
  | 'cycle'
  | 'mine';

export interface ClassStatRatings {
  offense: number; // 1..5
  defense: number; // 1..5
  mobility: number; // 1..5
  utility: number; // 1..5
  range: number; // 1..5
}

export interface ClassDef {
  id: ClassId;
  name: string;
  role: string;
  hp: number;
  baseDmg: number;
  rangeTiles: number;
  maxAmmo: number;
  reloadSec: number;
  attackCooldownSec: number;
  moveSpeed: number; // pixels per second
  superCostDmg: number; // damage/healing equivalent needed to reach 100% superCharge
  colorHex: string;
  accentHex: string;
  aimType: AimType;
  autoTitle: string;
  autoDesc: string;
  superTitle: string;
  superDesc: string;
  stats: ClassStatRatings;
  /** Optional class-specific combat tuning constants */
  projectileSpeed?: number;
  aoeRadiusTiles?: number;
  coneAngleDeg?: number;
  healPerShot?: number;
}

export type JesterMode = 'shotgun' | 'gun' | 'slash';

export type JesterBoxOutcome =
  | 'smoke_invis'
  | 'stun_pulse'
  | 'speed_heal'
  | 'plasma_blast';

export interface JesterBoxState {
  active: boolean;
  outcome: JesterBoxOutcome | null;
  telegraph: string;
  telegraphTimer: number;
  x: number;
  y: number;
}

export interface BotDebugInfo {
  btStatus: string;
  activeNode: string;
  intent: string;
  targetId: string | null;
  targetPos: Vec2 | null;
  path: Vec2[];
  dangerScore: number;
  ammoPct: number;
  superReady: boolean;
}

export interface BrawlerState {
  id: string;
  name: string;
  team: TeamId;
  classId: ClassId;
  isPlayer: boolean;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  aimAngle: number;
  hp: number;
  maxHp: number;
  ammo: number; // 0..maxAmmo float
  maxAmmo: number;
  reloadTimer: number;
  fireCooldown: number;
  superCharge: number; // 0..1
  flashCooldown: number; // 0..16 seconds
  shieldTimer: number;
  shieldHp: number;
  speedBuffTimer: number;
  invisTimer: number;
  stunTimer: number;
  alive: boolean;
  respawnTimer: number;
  coresHeld: number;
  kills: number;
  deaths: number;
  jesterCycle: 0 | 1 | 2;
  jesterMode: JesterMode;
  jesterBoxState: JesterBoxState;
  jesterBoxTelegraph: string;
  spawnProtectTimer: number;
  visibleToEnemy: boolean;
  inBush: boolean;
  attackAnimAngle: number;
  superAnimTimer: number;
  outOfCombatTimer: number;
  isRegenerating: boolean;
  burnTimer: number;
  burnTickTimer: number;
  burnDamagePerTick: number;
  burnSourceId: string | null;
  poisonTimer: number;
  poisonTickTimer: number;
  poisonDamagePerTick: number;
  poisonSourceId: string | null;
  /** The gadget this brawler has equipped, and its live runtime state. */
  gadgetId: GadgetId;
  gadget: GadgetState;
  aiDebug?: BotDebugInfo;
  /** Optional combat/animation helper timers */
  radius?: number;
  dashTimer?: number;
  dashVx?: number;
  dashVy?: number;
  attackAnimTimer?: number;
  hitFlashTimer?: number;
  revealedTimer?: number;
  lastDamagedBy?: string | null;
  damageDealt?: number;
}

export type ProjectileKind =
  | 'melee_cone'
  | 'cleave_arc'
  | 'medic_bolt'
  | 'dagger_dash'
  | 'dagger_slash'
  | 'venom_shuriken'
  | 'railgun'
  | 'laser_pierce'
  | 'lob_bomb'
  | 'cluster_bomblet'
  | 'jester_shot'
  | 'jester_slash'
  | 'shock_mine_throw'
  // Gadget projectiles
  | 'grapple_hook'
  | 'wave_breaker'
  | 'damage_bank_bolt'
  | 'toxic_flask'
  | 'spotter_slug'
  | 'thermite_charge'
  | 'mirror_card';

export interface ProjectileState {
  id: string;
  ownerId: string;
  team: TeamId;
  classId: ClassId;
  kind: ProjectileKind;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  angle: number;
  radius: number;
  damage: number;
  healAmount: number;
  speed: number;
  maxRange: number;
  traveled: number;
  elapsed: number;
  flightDuration: number;
  lobbed: boolean;
  pierceWalls: boolean;
  pierceTargets: boolean;
  destroysCrates: boolean;
  aoeRadius: number;
  hitIds: string[];
  colorHex: string;
  alive: boolean;
  falloffExp?: number;
  minDamageRatio?: number;
}

export type ZoneType =
  | 'heal_ring'
  | 'shock_mine'
  | 'gravity_well'
  | 'whirlwind'
  | 'cluster_telegraph'
  | 'cyber_box'
  | 'gadget_burn_field'
  | 'gadget_mine'
  | 'gadget_toxic_flask'
  | 'gadget_firewall'
  | 'gadget_nano_barrier';

export interface ZoneState {
  id: string;
  ownerId: string;
  team: TeamId;
  type: ZoneType;
  x: number;
  y: number;
  radius: number;
  elapsed: number;
  duration: number;
  tickInterval: number;
  tickTimer: number;
  damagePerTick: number;
  healPerTick: number;
  pullForce: number;
  stunDuration: number;
  slowFactor: number;
  colorHex: string;
  triggered: boolean;
  jesterOutcome?: JesterBoxOutcome;
  telegraphLabel?: string;
}

export interface CorePickup {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  origin: 'central' | 'drop';
  active: boolean;
  pickupDelay: number;
  bobPhase: number;
}

export type PopupKind =
  | 'damage'
  | 'heal'
  | 'crit'
  | 'shield'
  | 'status'
  | 'core';

export interface DamagePopup {
  id: string;
  x: number;
  y: number;
  vy: number;
  text: string;
  value: number;
  kind: PopupKind;
  colorHex: string;
  elapsed: number;
  duration: number;
}

export type ParticleShape = 'circle' | 'spark' | 'ring' | 'square';

export interface ParticleState {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  endSize: number;
  colorHex: string;
  alpha: number;
  elapsed: number;
  duration: number;
  shape: ParticleShape;
  rotation: number;
  vRot: number;
}

export interface MatchConfig {
  playerClassId: ClassId;
  /** Which of the class's three gadgets the player brings. */
  playerGadgetId: GadgetId;
  teamSize: TeamSize;
  mapId: MapId;
  mode: GameMode;
  difficulty: BotDifficulty;
  botComp: BotComp;
  playerName?: string;
}

export type MatchPhase = 'lobby' | 'countdown' | 'playing' | 'gameover';

export interface KillFeedEntry {
  id: string;
  killerName: string;
  killerTeam: TeamId;
  killerClass: ClassId;
  victimName: string;
  victimTeam: TeamId;
  victimClass: ClassId;
  timestamp: number;
}

export interface CrateRespawnEntry {
  col: number;
  row: number;
  remaining: number;
  total: number;
}

export interface MatchState {
  config: MatchConfig;
  phase: MatchPhase;
  elapsed: number;
  countdownTimer: number;
  matchTimeRemaining: number;
  blueScore: number;
  redScore: number;
  blueCountdownTimer: number;
  redCountdownTimer: number;
  winCores: number;
  winBountyScore: number;
  mapId: MapId;
  grid: TileType[][];
  crateHp: number[][];
  crateRespawns: CrateRespawnEntry[];
  coreSpawnTimer: number;
  brawlers: BrawlerState[];
  projectiles: ProjectileState[];
  zones: ZoneState[];
  cores: CorePickup[];
  popups: DamagePopup[];
  particles: ParticleState[];
  killFeed: KillFeedEntry[];
  winner: TeamId | 'draw' | null;
  endReason: string;
  screenShake: number;
}

export interface InputState {
  moveX: number; // -1..1
  moveY: number; // -1..1
  aimX: number; // normalized or world delta
  aimY: number;
  aimAngle: number; // radians
  isAiming: boolean;
  attackPressed: boolean;
  attackJustPressed: boolean;
  superPressed: boolean;
  superJustPressed: boolean;
  flashJustPressed: boolean;
  gadgetJustPressed: boolean;
  autoAim: boolean;
}

export interface SimulationSnapshot {
  phase: MatchPhase;
  elapsed: number;
  countdownTimer: number;
  matchTimeRemaining: number;
  blueScore: number;
  redScore: number;
  blueCountdownTimer: number;
  redCountdownTimer: number;
  winner: TeamId | 'draw' | null;
  endReason: string;
  player: BrawlerState | null;
  brawlers: BrawlerState[];
  projectiles: ProjectileState[];
  zones: ZoneState[];
  cores: CorePickup[];
  popups: DamagePopup[];
  particles: ParticleState[];
  killFeed: KillFeedEntry[];
  grid: TileType[][];
  crateRespawns: CrateRespawnEntry[];
  screenShake: number;
}

export interface SimulationEvent {
  type:
    | 'melee'
    | 'laser'
    | 'bomb'
    | 'hit'
    | 'heal'
    | 'flash'
    | 'super'
    | 'corePickup'
    | 'countdown'
    | 'kill'
    | 'crateBreak'
    | 'crate_respawn'
    | 'gadget'
    | 'victory'
    | 'defeat';
  x?: number;
  y?: number;
  classId?: ClassId;
  team?: TeamId;
  value?: number;
}

export interface ISimulationEngine {
  readonly state: MatchState;
  startMatch(config: MatchConfig): void;
  step(dt: number, playerInput: InputState): SimulationEvent[];
  getSnapshot(): SimulationSnapshot;
  resetToLobby(): void;
}

export interface MapThemeColors {
  floorPrimary: string;
  floorSecondary: string;
  wallTop: string;
  wallSide: string;
  wallAccent: string;
  crateFill: string;
  crateGlow: string;
  bushFill: string;
  bushGlow: string;
  coreGlow: string;
  ambientHex: string;
}

export interface MapDefinition {
  id: MapId;
  name: string;
  subtitle: string;
  description: string;
  width: number;
  height: number;
  tileSize: number;
  grid: TileType[][];
  redSpawns: Vec2[]; // tile coordinates (col, row)
  blueSpawns: Vec2[]; // tile coordinates (col, row)
  coreSpawns: Vec2[]; // tile coordinates (col, row)
  theme: MapThemeColors;
}
