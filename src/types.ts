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
export type GameMode = 'core_grab' | 'bounty' | 'control' | 'horde' | 'outbreak';
/** True for the two co-op PvE modes (Cyber Horde mission + Dead Circuit rounds). */
export type PveMode = 'horde' | 'outbreak';

export const PVE_MODES: readonly PveMode[] = ['horde', 'outbreak'];

export function isPveMode(mode: GameMode): mode is PveMode {
  return mode === 'horde' || mode === 'outbreak';
}
export type ZombieArchetype = 'runner' | 'spitter' | 'brute' | 'boss';

/** Dead Circuit (outbreak) round-based zombies: persistent squad upgrades bought with Salvage. */
export type RigModId = 'plating' | 'coil' | 'secondwind';

/** Dead Circuit power-up drops. */
export type SurgeKind = 'full_charge' | 'double_salvage' | 'emp' | 'overclock';

export type OutbreakStationKind =
  | 'blind_cache'
  | 'rig_plating'
  | 'rig_coil'
  | 'rig_secondwind'
  | 'charge'
  | 'stim';

export type OutbreakRoundType = 'normal' | 'frenzy' | 'boss';

/** A barricaded entry point zombies tear through in Dead Circuit. */
export interface BreachPointState {
  id: string;
  col: number;
  row: number;
  x: number;
  y: number;
  planks: number;
  maxPlanks: number;
  /** 0..1 progress of the plank currently being torn down. */
  tearProgress: number;
  /** Zombies waiting behind this breach (not yet in the arena). */
  queued: number;
  /** Seconds until the next queued zombie enters once the breach is open. */
  spawnCooldown: number;
  /** Decaying 0..1 pulse when a zombie enters or a plank breaks (VFX). */
  pulse: number;
}

export interface OutbreakStationState {
  id: string;
  kind: OutbreakStationKind;
  col: number;
  row: number;
  x: number;
  y: number;
  cost: number;
  cooldown: number;
  maxCooldown: number;
  uses: number;
  /** 0..1 hold-to-buy progress for the local player. */
  holdProgress: number;
}

/** What the local player can buy right now (station or barricade repair). */
export interface OutbreakPrompt {
  kind: 'station' | 'repair';
  targetId: string;
  label: string;
  cost: number;
  affordable: boolean;
  /** 0..1 hold progress. */
  progress: number;
  detail: string;
}

export interface OutbreakState {
  round: number;
  roundType: OutbreakRoundType;
  roundTitle: string;
  intermissionTimer: number;
  zombiesRemaining: number;
  totalRoundZombies: number;
  /** Squad-shared currency. */
  salvage: number;
  salvageEarned: number;
  breaches: BreachPointState[];
  stations: OutbreakStationState[];
  /** Surge pickups lying on the arena floor. */
  supplyDrops: SupplyDropState[];
  doubleSalvageTimer: number;
  overclockTimer: number;
  killsSinceSurge: number;
  surgePityAt: number;
  prompt: OutbreakPrompt | null;
  squadWiped: boolean;
  downsThisRun: number;
  revivesThisRun: number;
}

/** Short teammate-bot comms line, surfaced in the HUD. */
export interface BotCallout {
  id: string;
  brawlerId: string;
  brawlerName: string;
  team: TeamId;
  kind: 'enemy' | 'assist' | 'revive' | 'objective' | 'danger' | 'status';
  text: string;
  x: number;
  y: number;
  timestamp: number;
}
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

export interface HordeClassPerkDef {
  title: string;
  summary: string;
  colorHex: string;
}

export type HordeAugmentId =
  | 'overclock'
  | 'aegis'
  | 'vampiric'
  | 'rapid'
  | 'kinetics'
  | 'capacitor';

export interface HordeAugmentDef {
  id: HordeAugmentId;
  name: string;
  desc: string;
  colorHex: string;
  tag: string;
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
  hordePerk: HordeClassPerkDef;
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
  assists: number;
  damageDealt: number;
  healingDone: number;
  objectiveScore: number;
  killStreak: number;
  multiKillCount: number;
  multiKillTimer: number;
  /** Star bounty value in 'bounty' mode (starts 2, +1 per kill up to 7, resets to 2 on death). */
  bountyValue: number;
  /** True for Red Cyber-Zombie enemies in 'horde' PvE mode. */
  isZombie: boolean;
  /** Archetype for Cyber-Zombies in 'horde' mode, or null for normal brawlers. */
  zombieArchetype: ZombieArchetype | null;
  /** Stacked PvE Cyber-Augments acquired during a 'horde' run (empty in PvP). */
  hordeAugments: HordeAugmentId[];
  /** Solo Horde Phoenix Core revives remaining (1 in 1v1 Horde, 0 otherwise). */
  phoenixCharges: number;
  jesterCycle: 0 | 1 | 2;
  jesterMode: JesterMode;
  jesterBoxState: JesterBoxState;
  jesterBoxTelegraph: string;
  /** Backwards-compatible alias kept in sync with spawnShieldTimer. */
  spawnProtectTimer: number;
  /** Spawn invulnerability shield timer (2.0s on spawn/respawn, breaks early on firing). */
  spawnShieldTimer: number;
  /** Remaining Overcharge buff duration (8.0s: +20% dmg, +15% move speed, +25% reload speed). */
  overchargeTimer: number;
  /** Remaining airborne time while launched by a Jump Pad (0 = grounded). */
  jumpAirTimer: number;
  /** Total flight duration of the current Jump Pad arc. */
  jumpDuration: number;
  jumpStartX: number;
  jumpStartY: number;
  jumpTargetX: number;
  jumpTargetY: number;
  visibleToEnemy: boolean;
  inBush: boolean;
  attackAnimAngle: number;
  attackAnimTimer: number;
  hitFlashTimer: number;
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
  revealedTimer?: number;
  lastDamagedBy?: string | null;
  /** Dead Circuit: downed and waiting for a teammate revive. */
  downed: boolean;
  /** Seconds left before a downed brawler bleeds out (Dead Circuit). */
  bleedoutTimer: number;
  /** 0..1 progress of an in-progress revive performed BY this brawler. */
  reviveProgress: number;
  /** Id of the downed brawler this brawler is reviving, or null. */
  reviveTargetId: string | null;
  /** Dead Circuit rig mods owned. */
  rigMods: RigModId[];
  /** Remaining Second Wind self-revives. */
  secondWindCharges: number;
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
  | 'boss_slam_telegraph'
  | 'cryo_napalm'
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
  /** Endless Overdrive mode for Cyber Horde (continues infinitely into Wave 6+). */
  hordeEndless?: boolean;
  /** Seed for the simulation RNG. Omit for a time-based seed; set for deterministic replays/tests. */
  seed?: number;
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

export interface JumpPadDef {
  id: string;
  /** Launch pad tile coordinates (col, row). */
  tile: Vec2;
  /** Landing destination tile coordinates (col, row). */
  targetTile: Vec2;
  /** Flight duration in seconds (default 0.55). */
  airDuration?: number;
  /** Cooldown in seconds after a launch (default 4.0). */
  cooldownSec?: number;
}

export interface JumpPadState {
  id: string;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  radius: number;
  airDuration: number;
  cooldown: number;
  maxCooldown: number;
  angle: number;
  /** Decaying 1..0 pulse right after launching a brawler (for VFX). */
  triggerPulse: number;
}

export interface OverchargeNodeDef {
  id: string;
  /** Spawn tile coordinates (col, row). */
  tile: Vec2;
  /** Delay before first spawn in seconds (default 15). */
  initialDelaySec?: number;
  /** Respawn interval after pickup in seconds (default 25). */
  respawnSec?: number;
}

export interface OverchargeNodeState {
  id: string;
  x: number;
  y: number;
  radius: number;
  active: boolean;
  respawnTimer: number;
  respawnDuration: number;
  pulsePhase: number;
}

export interface ControlZoneDef {
  /** Center tile coordinates (col, row). */
  centerTile: Vec2;
  /** Zone radius in tiles (default 3.2). */
  radiusTiles?: number;
}

export interface ControlZoneState {
  x: number;
  y: number;
  radius: number;
  /** Blue capture progress 0..100. */
  blueProgress: number;
  /** Red capture progress 0..100. */
  redProgress: number;
  /** Team currently capturing the zone, or null if neutral/contested. */
  controllingTeam: TeamId | null;
  /** True when both teams have alive grounded brawlers in the zone. */
  contested: boolean;
  /** True when a team is at 99%+ and the opposing team is contesting. */
  overtime: boolean;
  blueCount: number;
  redCount: number;
}

export type SupplyDropKind = 'medkit' | 'overcharge' | SurgeKind;

export interface SupplyDropState {
  id: string;
  kind: SupplyDropKind;
  x: number;
  y: number;
  radius: number;
  active: boolean;
  bobPhase: number;
  ttl: number;
}

export interface HordeState {
  wave: number;
  maxWaves: number;
  zombiesRemaining: number;
  totalWaveZombies: number;
  intermissionTimer: number;
  bossActive: boolean;
  bossName: string;
  bossHp: number;
  bossMaxHp: number;
  bossEnraged: boolean;
  score: number;
  supplyDrops: SupplyDropState[];
  stageTitle: string;
  sectorProgress: number;
  augmentDraftActive: boolean;
  augmentChoices: HordeAugmentId[];
  augmentTimer: number;
  selectedAugments: HordeAugmentId[];
  endless: boolean;
}

export interface BrawlerMatchStats {
  id: string;
  name: string;
  team: TeamId;
  classId: ClassId;
  gadgetId: GadgetId;
  isPlayer: boolean;
  kills: number;
  deaths: number;
  assists: number;
  damageDealt: number;
  healingDone: number;
  objectiveScore: number;
  mvpScore: number;
  isMvp: boolean;
}

export type GraphicsQuality = 'low' | 'balanced' | 'high';

export interface SettingsState {
  masterVolume: number; // 0..1
  sfxVolume: number; // 0..1
  musicVolume: number; // 0..1
  muted: boolean;
  graphicsQuality: GraphicsQuality;
  screenShakeScale: number; // 0..1.5
  showMinimap: boolean;
  /** Announcer voice lines on/off. */
  announcer: boolean;
}

export const SETTINGS_STORAGE_KEY = 'gxu_cyber_brawl_settings_v1';

export const DEFAULT_SETTINGS: SettingsState = {
  masterVolume: 0.7,
  sfxVolume: 0.85,
  musicVolume: 0.35,
  muted: false,
  graphicsQuality: 'high',
  screenShakeScale: 1.0,
  showMinimap: true,
  announcer: true,
};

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
  jumpPads: JumpPadState[];
  overchargeNodes: OverchargeNodeState[];
  controlZone: ControlZoneState | null;
  horde: HordeState | null;
  outbreak: OutbreakState | null;
  /** Filled by the AI; drained by step() into 'callout' events and the snapshot ring buffer. */
  pendingCallouts: BotCallout[];
  popups: DamagePopup[];
  particles: ParticleState[];
  killFeed: KillFeedEntry[];
  winner: TeamId | 'draw' | null;
  endReason: string;
  screenShake: number;
  hitStopTimer: number;
  mvpId: string | null;
  matchStats: BrawlerMatchStats[];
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
  /** Dead Circuit: hold to buy at a station or repair a barricade. */
  interactPressed: boolean;
  interactJustPressed: boolean;
  autoAim: boolean;
}

export interface SimulationSnapshot {
  mode: GameMode;
  mapId: MapId;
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
  jumpPads: JumpPadState[];
  overchargeNodes: OverchargeNodeState[];
  controlZone: ControlZoneState | null;
  horde: HordeState | null;
  outbreak: OutbreakState | null;
  /** Most recent teammate callouts (newest last, capped at 6). */
  callouts: BotCallout[];
  popups: DamagePopup[];
  particles: ParticleState[];
  killFeed: KillFeedEntry[];
  grid: TileType[][];
  crateRespawns: CrateRespawnEntry[];
  screenShake: number;
  hitStopTimer: number;
  mvpId: string | null;
  matchStats: BrawlerMatchStats[];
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
    | 'jumpPad'
    | 'overcharge'
    | 'controlCapture'
    | 'multikill'
    | 'hitstop'
    | 'waveStart'
    | 'waveClear'
    | 'bossSpawn'
    | 'bossSlam'
    | 'supplyPickup'
    | 'hyperSurge'
    | 'bountyClaimed'
    | 'augmentPick'
    | 'chainLightning'
    | 'thorns'
    | 'phoenixRevive'
    | 'victory'
    | 'defeat'
    // Dead Circuit (outbreak) + shared ceremony
    | 'roundStart'
    | 'roundClear'
    | 'specialRound'
    | 'salvage'
    | 'buy'
    | 'buyFail'
    | 'downed'
    | 'revived'
    | 'bleedout'
    | 'breachTear'
    | 'breachRepair'
    | 'breachOpen'
    | 'surge'
    | 'emp'
    | 'squadWipe'
    | 'callout'
    | 'finalKill';
  x?: number;
  y?: number;
  targetX?: number;
  targetY?: number;
  classId?: ClassId;
  team?: TeamId;
  value?: number;
  label?: string;
  brawlerId?: string;
}

export interface ISimulationEngine {
  readonly state: MatchState;
  startMatch(config: MatchConfig): void;
  step(dt: number, playerInput: InputState): SimulationEvent[];
  getSnapshot(): SimulationSnapshot;
  resetToLobby(): void;
  selectHordeAugment?(id: HordeAugmentId): boolean;
  /** Dead Circuit: start the next round early during intermission. */
  skipOutbreakIntermission?(): boolean;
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
  jumpPads?: JumpPadDef[];
  overchargeNodes?: OverchargeNodeDef[];
  controlZone?: ControlZoneDef;
  theme: MapThemeColors;
}
