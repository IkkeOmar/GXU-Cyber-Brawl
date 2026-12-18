import { BehaviourTree, State } from 'mistreevous';
import { getClassDef } from '../data/classes';
import {
  BLUE_SPAWNS,
  CENTRAL_CORE_TILE,
  GRID_HEIGHT,
  GRID_WIDTH,
  RED_SPAWNS,
  TILE_SIZE,
  tileToWorldCenter,
  worldToTile,
} from '../data/maps';
import type {
  BotDifficulty,
  BrawlerState,
  CorePickup,
  JumpPadState,
  MatchState,
  OverchargeNodeState,
  ProjectileState,
  SupplyDropState,
  TileType,
  Vec2,
  ZoneState,
} from '../types';
import type { Pathfinder } from './Pathfinder';
import type { SteeringRequest } from './Steering';

export interface DifficultyProfile {
  difficulty: BotDifficulty;
  btIntervalSec: number;
  reactionDelaySec: number;
  aimSpreadRad: number;
  aimLeadFactor: number;
  dodgeChance: number;
  superChance: number;
  flashChance: number;
  gadgetChance: number;
  tacticalObjectChance: number;
  fireDelayMultiplier: number;
  firePauseSec: number;
}

export const DIFFICULTY_PROFILES: Record<BotDifficulty, DifficultyProfile> = {
  easy: {
    difficulty: 'easy',
    btIntervalSec: 0.18,
    reactionDelaySec: 0.42,
    aimSpreadRad: 0.18,
    aimLeadFactor: 0.2,
    dodgeChance: 0.25,
    superChance: 0.5,
    flashChance: 0.12,
    gadgetChance: 0.3,
    tacticalObjectChance: 0.35,
    fireDelayMultiplier: 1.3,
    firePauseSec: 0.44,
  },
  normal: {
    difficulty: 'normal',
    btIntervalSec: 0.1,
    reactionDelaySec: 0.16,
    aimSpreadRad: 0.08,
    aimLeadFactor: 0.68,
    dodgeChance: 0.74,
    superChance: 0.88,
    flashChance: 0.58,
    gadgetChance: 0.68,
    tacticalObjectChance: 0.75,
    fireDelayMultiplier: 1.04,
    firePauseSec: 0.24,
  },
  hard: {
    difficulty: 'hard',
    btIntervalSec: 0.08,
    reactionDelaySec: 0.05,
    aimSpreadRad: 0.025,
    aimLeadFactor: 0.96,
    dodgeChance: 0.96,
    superChance: 1.0,
    flashChance: 0.92,
    gadgetChance: 0.95,
    tacticalObjectChance: 0.98,
    fireDelayMultiplier: 1.0,
    firePauseSec: 0.12,
  },
};

export interface BotDecision {
  steering: SteeringRequest;
  aimAngle: number;
  wantAttack: boolean;
  wantSuper: boolean;
  wantFlash: boolean;
  wantGadget: boolean;
  btStatus: string;
  activeNode: string;
  intent: string;
  targetId: string | null;
  targetPos: Vec2 | null;
  dangerScore: number;
}

interface DangerAssessment {
  score: number;
  critical: boolean;
  escapePos: Vec2 | null;
  fleeCenter: Vec2 | null;
}

type BTDefinition = ConstructorParameters<typeof BehaviourTree>[0];

const BOT_BEHAVIOR_TREE_DEF: BTDefinition = {
  type: 'root',
  child: {
    type: 'selector',
    children: [
      {
        type: 'sequence',
        while: { call: 'canZombieBehavior' },
        children: [{ type: 'action', call: 'zombieAct' }],
      },
      {
        type: 'sequence',
        while: { call: 'canDodgeHazard' },
        children: [{ type: 'action', call: 'dodgeHazard' }],
      },
      {
        type: 'sequence',
        while: { call: 'canRetreat' },
        children: [{ type: 'action', call: 'retreatToSafety' }],
      },
      {
        type: 'sequence',
        while: { call: 'canHealAlly' },
        children: [{ type: 'action', call: 'healInjuredAlly' }],
      },
      {
        type: 'sequence',
        while: { call: 'canGrabOvercharge' },
        children: [{ type: 'action', call: 'grabOvercharge' }],
      },
      {
        type: 'sequence',
        while: { call: 'canGrabSupplyDrop' },
        children: [{ type: 'action', call: 'grabSupplyDrop' }],
      },
      {
        type: 'sequence',
        while: { call: 'canContestControl' },
        children: [{ type: 'action', call: 'contestControl' }],
      },
      {
        type: 'sequence',
        while: { call: 'canContestCore' },
        children: [{ type: 'action', call: 'contestCore' }],
      },
      {
        type: 'sequence',
        while: { call: 'canBushAmbush' },
        children: [{ type: 'action', call: 'bushAmbush' }],
      },
      {
        type: 'sequence',
        children: [{ type: 'action', call: 'combatEngage' }],
      },
    ],
  },
};

const GADGET_PROJECTILE_SPEEDS: Readonly<Record<string, number>> = {
  brawler_grapple: 900,
  brawler_wavebreak: 1000,
  mech_damagebank: 900,
  assassin_toxicflask: 620,
  hunter_spotter: 1100,
  hazard_thermite: 560,
  jester_mirrorshot: 820,
};

function isMeleeThreat(b: BrawlerState): boolean {
  if (b.isZombie) {
    return b.zombieArchetype !== 'spitter';
  }
  if (b.classId === 'brawler' || b.classId === 'mech' || b.classId === 'assassin') {
    return true;
  }
  return b.classId === 'jester' && (b.jesterMode === 'slash' || b.jesterMode === 'shotgun');
}

function hashBotSlot(botId: string): number {
  let h = 0;
  for (let i = 0; i < botId.length; i++) {
    h = (h * 31 + botId.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Per-bot Mistreevous BehaviourTree controller running at ~8-12 Hz (scaled by difficulty).
 * Supports all 4 modes (Core Grab, Star-Bounty, Cyber Control KOTH, PvE Cyber-Zombies Horde),
 * Jump Pads, Overcharge Nodes, role-authentic micro, and all 24 gadgets (including 2-press Damage Bank).
 */
export class BotBehaviorAgent {
  public readonly botId: string;
  private readonly botSlotHash: number;
  private readonly tree: BehaviourTree;
  private readonly pathfinder: Pathfinder;
  private profile: DifficultyProfile;

  // Tick & reaction timers
  private btTimer: number;
  private reactionTimer = 0;
  private fireGateTimer = 0;
  private strafeTimer = 0;
  private strafeSign = 1;
  private padCommitTimer = 0;
  private committedPadId: string | null = null;

  // Hysteresis & tactical memory
  private isRetreating = false;
  private ambushTimer = 0;
  private ambushCooldown = 0;
  private ambushBushPos: Vec2 | null = null;
  private dodgeCommitted = false;
  private dodgeRollCooldown = 0;
  private lastKnownEnemyPos: Vec2 | null = null;
  private lastKnownEnemyAge = 99;
  private lastTargetId: string | null = null;

  // Scratch vectors to avoid per-tick garbage collection spikes
  private readonly scratchBotPos: Vec2 = { x: 0, y: 0 };
  private readonly scratchTargetPos: Vec2 = { x: 0, y: 0 };

  // Per-tick live context read by Mistreevous guards & actions
  private currentMatch!: MatchState;
  private currentBot!: BrawlerState;
  private currentDanger: DangerAssessment = {
    score: 0,
    critical: false,
    escapePos: null,
    fleeCenter: null,
  };
  private currentTarget: BrawlerState | null = null;
  private currentInjuredAlly: BrawlerState | null = null;
  private currentCore: CorePickup | null = null;
  private currentOvercharge: OverchargeNodeState | null = null;
  private currentSupplyDrop: SupplyDropState | null = null;
  private currentActiveNode = 'combatEngage';
  private currentBtStatus = 'RUNNING';

  private decision: BotDecision;

  constructor(
    botId: string,
    profile: DifficultyProfile,
    pathfinder: Pathfinder,
    staggerOffsetSec = 0
  ) {
    this.botId = botId;
    this.botSlotHash = hashBotSlot(botId);
    this.profile = profile;
    this.pathfinder = pathfinder;
    this.btTimer = staggerOffsetSec;
    this.strafeSign = (this.botSlotHash & 1) === 0 ? 1 : -1;

    this.decision = {
      steering: {
        mode: 'seek',
        path: [],
        targetPos: null,
        fleePos: null,
      },
      aimAngle: -Math.PI * 0.5,
      wantAttack: false,
      wantSuper: false,
      wantFlash: false,
      wantGadget: false,
      btStatus: 'READY',
      activeNode: 'combatEngage',
      intent: 'initializing',
      targetId: null,
      targetPos: null,
      dangerScore: 0,
    };

    const agentBindings = {
      canZombieBehavior: () => this.guardZombieBehavior(),
      zombieAct: () => this.actZombie(),
      canDodgeHazard: () => this.guardDodgeHazard(),
      dodgeHazard: () => this.actDodgeHazard(),
      canRetreat: () => this.guardRetreat(),
      retreatToSafety: () => this.actRetreat(),
      canHealAlly: () => this.guardHealAlly(),
      healInjuredAlly: () => this.actHealAlly(),
      canGrabOvercharge: () => this.guardGrabOvercharge(),
      grabOvercharge: () => this.actGrabOvercharge(),
      canGrabSupplyDrop: () => this.guardGrabSupplyDrop(),
      grabSupplyDrop: () => this.actGrabSupplyDrop(),
      canContestControl: () => this.guardContestControl(),
      contestControl: () => this.actContestControl(),
      canContestCore: () => this.guardContestCore(),
      contestCore: () => this.actContestCore(),
      canBushAmbush: () => this.guardBushAmbush(),
      bushAmbush: () => this.actBushAmbush(),
      combatEngage: () => this.actCombatEngage(),
    };

    this.tree = new BehaviourTree(BOT_BEHAVIOR_TREE_DEF, agentBindings);
  }

  public setProfile(profile: DifficultyProfile): void {
    this.profile = profile;
  }

  public reset(bot: BrawlerState): void {
    this.tree.reset();
    this.isRetreating = false;
    this.ambushTimer = 0;
    this.ambushCooldown = 0;
    this.ambushBushPos = null;
    this.dodgeCommitted = false;
    this.dodgeRollCooldown = 0;
    this.padCommitTimer = 0;
    this.committedPadId = null;
    this.lastKnownEnemyPos = null;
    this.lastKnownEnemyAge = 99;
    this.lastTargetId = null;
    this.reactionTimer = 0;
    this.fireGateTimer = 0;
    // Symmetrical initial facing toward arena center (no Blue/Red directional bias)
    this.decision.aimAngle = bot.team === 'blue' ? -Math.PI * 0.5 : Math.PI * 0.5;
    this.decision.wantAttack = false;
    this.decision.wantSuper = false;
    this.decision.wantFlash = false;
    this.decision.wantGadget = false;
    this.decision.steering.path = [];
  }

  /**
   * Advances timers at 60 Hz, steps the Mistreevous BehaviorTree at ~8-12 Hz,
   * and returns one-frame Attack / Super / Flash / Gadget triggers + continuous steering request.
   * Zero heavy raycasts on non-BT frames to keep CPU usage minimal.
   */
  public update(match: MatchState, bot: BrawlerState, dt: number): BotDecision {
    this.currentMatch = match;
    this.currentBot = bot;

    // Clear one-shot triggers from previous 60 Hz frame
    this.decision.wantAttack = false;
    this.decision.wantSuper = false;
    this.decision.wantFlash = false;
    this.decision.wantGadget = false;

    if (!bot.alive || bot.stunTimer > 0) {
      if (!bot.alive) {
        this.isRetreating = false;
        this.ambushBushPos = null;
        this.committedPadId = null;
        this.padCommitTimer = 0;
      }
      this.decision.intent = bot.stunTimer > 0 ? 'stunned' : 'respawning';
      this.decision.btStatus = 'IDLE';
      this.decision.steering.mode = 'hold';
      this.decision.steering.path = [];
      this.decision.steering.targetPos = null;
      this.decision.steering.fleePos = null;
      return this.decision;
    }

    // While launched airborne from a Jump Pad, track target aim and wait for landing
    if (bot.jumpAirTimer > 0) {
      this.committedPadId = null;
      this.padCommitTimer = 0;
      this.decision.intent = 'airborne_jump';
      this.decision.btStatus = 'AIRBORNE';
      this.decision.steering.mode = 'hold';
      this.decision.steering.path = [];
      this.decision.steering.targetPos = null;
      this.decision.steering.fleePos = null;
      return this.decision;
    }

    this.btTimer -= dt;
    this.reactionTimer = Math.max(0, this.reactionTimer - dt);
    this.fireGateTimer = Math.max(0, this.fireGateTimer - dt);
    this.dodgeRollCooldown = Math.max(0, this.dodgeRollCooldown - dt);
    this.ambushCooldown = Math.max(0, this.ambushCooldown - dt);
    this.padCommitTimer = Math.max(0, this.padCommitTimer - dt);
    if (this.padCommitTimer <= 0) {
      this.committedPadId = null;
    }
    this.lastKnownEnemyAge += dt;
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 0.65 + Math.random() * 0.85;
      this.strafeSign = Math.random() < 0.5 ? 1 : -1;
    }

    if (this.btTimer <= 0) {
      this.btTimer = bot.isZombie
        ? Math.max(0.12, this.profile.btIntervalSec)
        : this.profile.btIntervalSec;
      this.refreshPerception(match, bot);
      this.tree.step();
      this.currentBtStatus = this.tree.getState();
      this.decision.btStatus = this.currentBtStatus;
      this.decision.activeNode = this.currentActiveNode;
      this.decision.dangerScore = this.currentDanger.score;
    } else if (this.decision.steering.targetPos) {
      // O(1) cached path read at 60 Hz — zero raycasts between BT ticks!
      const cached = this.pathfinder.getPath(bot.id);
      if (cached.length > 0) {
        this.decision.steering.path = cached;
      }
    }

    return this.decision;
  }

  private refreshPerception(match: MatchState, bot: BrawlerState): void {
    this.currentTarget = this.selectBestEnemy(match, bot);

    if (bot.isZombie) {
      this.currentDanger.score = 0;
      this.currentDanger.critical = false;
      this.currentDanger.escapePos = null;
      this.currentDanger.fleeCenter = null;
      this.currentInjuredAlly = null;
      this.currentCore = null;
      this.currentOvercharge = null;
      this.currentSupplyDrop = null;
      return;
    }

    this.currentDanger = this.assessDanger(match, bot);
    this.currentInjuredAlly =
      bot.classId === 'medic' ? this.selectInjuredAlly(match, bot) : null;
    this.currentCore =
      match.config.mode === 'core_grab' ? this.selectBestCore(match, bot) : null;
    this.currentOvercharge = this.selectBestOvercharge(match, bot);
    this.currentSupplyDrop =
      match.config.mode === 'horde' ? this.selectBestSupplyDrop(match, bot) : null;

    if (this.currentTarget) {
      if (!this.lastKnownEnemyPos) {
        this.lastKnownEnemyPos = { x: this.currentTarget.x, y: this.currentTarget.y };
      } else {
        this.lastKnownEnemyPos.x = this.currentTarget.x;
        this.lastKnownEnemyPos.y = this.currentTarget.y;
      }
      this.lastKnownEnemyAge = 0;
      if (this.lastTargetId !== this.currentTarget.id) {
        this.lastTargetId = this.currentTarget.id;
        this.reactionTimer = this.profile.reactionDelaySec;
      }
    } else {
      this.lastTargetId = null;
    }

    if (this.currentDanger.score >= 0.45) {
      if (this.currentDanger.critical && this.profile.difficulty !== 'easy') {
        // Reliably react to critical telegraphs (Boss Slams, Cluster Bombs, Gravity Wells)
        this.dodgeCommitted = true;
      } else if (this.dodgeRollCooldown <= 0) {
        this.dodgeCommitted = Math.random() < this.profile.dodgeChance;
        this.dodgeRollCooldown = 0.4;
      }
    } else {
      this.dodgeCommitted = false;
    }
  }

  // ==================== BT Guards ====================

  private guardZombieBehavior(): boolean {
    return this.currentBot.isZombie === true;
  }

  private guardDodgeHazard(): boolean {
    return (
      this.currentDanger.score >= 0.45 &&
      this.dodgeCommitted &&
      this.currentDanger.escapePos !== null
    );
  }

  private guardRetreat(): boolean {
    const bot = this.currentBot;
    const match = this.currentMatch;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    const enemyNear =
      this.currentTarget !== null &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 6.5 * TILE_SIZE;

    // Never abandon a critical Overtime control contest unless on the brink of death
    if (
      match.config.mode === 'control' &&
      match.controlZone?.overtime &&
      hpRatio > 0.16
    ) {
      this.isRetreating = false;
      return false;
    }

    if (this.isRetreating) {
      const recoverThreshold = enemyNear ? 0.56 : 0.45;
      if (hpRatio >= recoverThreshold) {
        this.isRetreating = false;
      }
    } else {
      const lowHp = hpRatio < 0.29;
      const highCoreCaution =
        match.config.mode === 'core_grab' &&
        bot.coresHeld >= 5 &&
        hpRatio < 0.46 &&
        enemyNear;
      const highBountyCaution =
        match.config.mode === 'bounty' &&
        bot.bountyValue >= 5 &&
        hpRatio < 0.48 &&
        enemyNear;
      if (lowHp || highCoreCaution || highBountyCaution) {
        this.isRetreating = true;
      }
    }

    return this.isRetreating;
  }

  private guardHealAlly(): boolean {
    if (this.currentBot.classId !== 'medic') return false;
    // While Red Circuit is active, Medic heals allies by shooting enemies — let combat handle it!
    if (this.currentBot.gadgetId === 'medic_redgun' && this.currentBot.gadget.active && this.currentTarget) {
      return false;
    }
    return this.currentInjuredAlly !== null;
  }

  private guardGrabOvercharge(): boolean {
    if (!this.currentOvercharge) return false;
    const bot = this.currentBot;
    if (bot.overchargeTimer > 2.5) return false;

    const match = this.currentMatch;
    // Do not detour far for overcharge if enemy is actively capturing or about to win Control / Core Grab
    if (match.config.mode === 'control' && match.controlZone) {
      const cz = match.controlZone;
      const enemyProg = bot.team === 'blue' ? cz.redProgress : cz.blueProgress;
      const enemyOwnedUncontested =
        cz.controllingTeam !== null && cz.controllingTeam !== bot.team && !cz.contested;
      if (cz.overtime || enemyProg >= 80) return false;
      if (enemyOwnedUncontested) {
        const distOc = Math.hypot(
          this.currentOvercharge.x - bot.x,
          this.currentOvercharge.y - bot.y
        );
        if (distOc > 3.5 * TILE_SIZE) return false;
      }
    }
    if (match.config.mode === 'core_grab') {
      const enemyCd =
        bot.team === 'blue' ? match.redCountdownTimer : match.blueCountdownTimer;
      if (enemyCd > 0) return false;
    }

    return true;
  }

  private guardGrabSupplyDrop(): boolean {
    if (this.currentMatch.config.mode !== 'horde') return false;
    return this.currentSupplyDrop !== null;
  }

  private guardContestControl(): boolean {
    if (this.currentMatch.config.mode !== 'control') return false;
    const cz = this.currentMatch.controlZone;
    if (!cz) return false;

    const bot = this.currentBot;
    const distToZone = Math.hypot(cz.x - bot.x, cz.y - bot.y);
    const enemyOwned = cz.controllingTeam !== null && cz.controllingTeam !== bot.team;
    const weOwnUncontested = cz.controllingTeam === bot.team && !cz.contested;

    // Always contest if enemy owns, contested, overtime, or neutral
    if (cz.overtime || cz.contested || enemyOwned || cz.controllingTeam === null) {
      return true;
    }

    // If we own the zone cleanly, stay near/inside zone unless actively chasing a close kill
    if (weOwnUncontested) {
      const closeTarget =
        this.currentTarget !== null &&
        Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 4.5 * TILE_SIZE;
      if (distToZone > cz.radius * 1.15 && !closeTarget) {
        return true;
      }
      // Keep at least 1 ally inside the zone
      const allyCount = bot.team === 'blue' ? cz.blueCount : cz.redCount;
      if (allyCount === 0) return true;
      return !closeTarget;
    }

    return false;
  }

  private guardContestCore(): boolean {
    if (this.currentMatch.config.mode !== 'core_grab') return false;

    const bot = this.currentBot;
    const enemyCountdown =
      bot.team === 'blue'
        ? this.currentMatch.redCountdownTimer
        : this.currentMatch.blueCountdownTimer;
    if (enemyCountdown > 0) return true;

    if (this.currentCore !== null) return true;

    const closeEnemy =
      this.currentTarget !== null &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 3.6 * TILE_SIZE;
    return this.currentMatch.coreSpawnTimer <= 2.8 && !closeEnemy;
  }

  private guardBushAmbush(): boolean {
    const bot = this.currentBot;
    const match = this.currentMatch;
    if (match.config.mode === 'horde') return false;

    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    if (hpRatio < 0.42 || (bot.revealedTimer && bot.revealedTimer > 0)) {
      this.ambushBushPos = null;
      return false;
    }
    if (bot.coresHeld >= 5 || this.ambushCooldown > 0) {
      this.ambushBushPos = null;
      return false;
    }

    // Assassins, Brawlers, Jesters, and Glitchers excel at bush flanks/ambushes
    const ambushClass =
      bot.classId === 'assassin' ||
      bot.classId === 'brawler' ||
      bot.classId === 'jester' ||
      bot.classId === 'glitcher';
    if (!ambushClass) return false;

    const engageCheckTiles =
      bot.classId === 'jester' && bot.jesterMode === 'gun'
        ? 7.0
        : Math.max(4.5, getClassDef(bot.classId).rangeTiles);
    if (
      !bot.inBush &&
      this.currentTarget &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) <
        engageCheckTiles * TILE_SIZE
    ) {
      this.ambushBushPos = null;
      return false;
    }

    if (this.ambushBushPos) {
      this.ambushTimer += this.profile.btIntervalSec;
      if (this.ambushTimer > 3.8) {
        this.ambushBushPos = null;
        this.ambushTimer = 0;
        this.ambushCooldown = 7.5;
        return false;
      }
      return true;
    }

    const bush = this.findTacticalBush(match, bot);
    if (bush) {
      this.ambushBushPos = bush;
      this.ambushTimer = 0;
      return true;
    }
    return false;
  }

  // ==================== BT Actions ====================

  /**
   * Dedicated PvE Cyber-Zombie AI (Runner, Spitter, Brute, Boss) for 'horde' mode.
   * Runners fan out into flanking pack vectors around cover; Spitters hold fair mid-range
   * sightlines; Brutes & Bosses apply frontal pressure and weave telegraphed slams.
   */
  private actZombie(): State {
    const bot = this.currentBot;
    const archetype = bot.zombieArchetype ?? 'runner';
    const target = this.currentTarget;
    this.currentActiveNode = `zombie_${archetype}`;

    if (!target) {
      const center = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
      const path = this.requestBotPath(bot, center);
      this.decision.steering = {
        mode: 'seek',
        path,
        targetPos: center,
        fleePos: null,
      };
      this.decision.targetPos = center;
      this.decision.targetId = null;
      this.decision.intent = `zombie_${archetype}_advance`;
      this.decision.aimAngle = Math.atan2(center.y - bot.y, center.x - bot.x);
      return State.SUCCEEDED;
    }

    const classDef = getClassDef(bot.classId);
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;
    const dist = Math.hypot(dx, dy);
    const aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);
    this.decision.aimAngle = aimAngle;
    this.decision.targetId = target.id;
    this.decision.targetPos = { x: target.x, y: target.y };

    if (archetype === 'spitter') {
      // Spitters hold mid-range angles (4.2..6.5 tiles) and spread laterally so they don't stack
      const hasLos = this.hasBotLos(bot, target, 4);
      let moveGoal: Vec2 = { x: target.x, y: target.y };
      let mode: 'seek' | 'arrive' | 'flee' = 'seek';
      let fleePos: Vec2 | null = null;
      const flankBias = ((this.botSlotHash % 3) - 1) * 0.45;
      if (dist < 3.8 * TILE_SIZE && hasLos) {
        mode = 'flee';
        fleePos = { x: target.x, y: target.y };
        const away = Math.atan2(bot.y - target.y, bot.x - target.x) + flankBias * 0.5;
        moveGoal = this.clampWalkableGoal(
          bot.x + Math.cos(away) * 2.6 * TILE_SIZE,
          bot.y + Math.sin(away) * 2.6 * TILE_SIZE,
          bot
        );
      } else if (dist <= 6.4 * TILE_SIZE && hasLos) {
        mode = 'arrive';
        const angFromTarget = Math.atan2(bot.y - target.y, bot.x - target.x);
        moveGoal = this.clampWalkableGoal(
          target.x + Math.cos(angFromTarget + this.strafeSign * 0.35 + flankBias) * 5.2 * TILE_SIZE,
          target.y + Math.sin(angFromTarget + this.strafeSign * 0.35 + flankBias) * 5.2 * TILE_SIZE,
          bot
        );
      }
      const path = this.requestBotPath(bot, moveGoal);
      this.decision.steering = {
        mode,
        path,
        targetPos: moveGoal,
        fleePos,
        strafeSign: hasLos ? this.strafeSign : 0,
        strafeWeight: hasLos ? 0.34 : 0,
        arriveTolerance: 22,
      };
      this.decision.intent = 'zombie_spitter_fire';
      if (
        hasLos &&
        dist <= Math.max(6.8, classDef.rangeTiles) * TILE_SIZE &&
        bot.ammo >= 1 &&
        bot.fireCooldown <= 0
      ) {
        this.decision.wantAttack = true;
      }
      return State.SUCCEEDED;
    }

    if (archetype === 'boss') {
      // Boss (Apex / Omega): weaves forward pressure, triggers shockwave slam / taunt & cleaves
      const enraged = this.currentMatch.horde?.bossEnraged ?? false;
      const goalPos: Vec2 = { x: target.x, y: target.y };
      const path = this.requestBotPath(bot, goalPos);
      this.decision.steering = {
        mode: 'seek',
        path,
        targetPos: goalPos,
        fleePos: null,
        strafeSign: dist > 2.2 * TILE_SIZE && dist < 5.5 * TILE_SIZE ? this.strafeSign : 0,
        strafeWeight: enraged ? 0.24 : 0.14,
      };
      this.decision.intent = enraged ? 'zombie_boss_enraged' : 'zombie_boss_crush';
      if (bot.superCharge >= 1 && dist <= 4.6 * TILE_SIZE) {
        this.decision.wantSuper = true;
      } else if (
        bot.gadget.cooldown <= 0 &&
        dist > 2.2 * TILE_SIZE &&
        dist <= 4.8 * TILE_SIZE
      ) {
        this.decision.wantGadget = true;
      } else if (
        dist <= Math.max(3.1, classDef.rangeTiles) * TILE_SIZE &&
        bot.ammo >= 1 &&
        bot.fireCooldown <= 0
      ) {
        this.decision.wantAttack = true;
      }
      return State.SUCCEEDED;
    }

    // Runner & Brute: pack flanking! Runners offset approach angle by slot so packs pincer around cover
    const isRunner = archetype === 'runner';
    let moveGoal: Vec2 = { x: target.x, y: target.y };
    if (isRunner && dist > 3.2 * TILE_SIZE && dist < 9.5 * TILE_SIZE) {
      const slot = (this.botSlotHash % 3) - 1; // -1 left flank, 0 center, +1 right flank
      if (slot !== 0) {
        const toBotAngle = Math.atan2(bot.y - target.y, bot.x - target.x);
        const flankAngle = toBotAngle + slot * 0.65;
        const flankDist = Math.max(2.0 * TILE_SIZE, dist * 0.45);
        moveGoal = this.clampWalkableGoal(
          target.x + Math.cos(flankAngle) * flankDist,
          target.y + Math.sin(flankAngle) * flankDist,
          bot
        );
      }
    }
    const navGoal = isRunner
      ? this.maybeDetourViaJumpPad(this.currentMatch, bot, moveGoal)
      : moveGoal;
    const path = this.requestBotPath(bot, navGoal);
    this.decision.steering = {
      mode: 'seek',
      path,
      targetPos: navGoal,
      fleePos: null,
      strafeSign: isRunner && dist > 2.2 * TILE_SIZE ? this.strafeSign : 0,
      strafeWeight: isRunner && dist > 2.2 * TILE_SIZE ? 0.28 : 0,
    };
    this.decision.intent = isRunner ? 'zombie_runner_flank' : 'zombie_brute_smash';

    const attackReach = Math.max(classDef.rangeTiles, isRunner ? 2.6 : 2.8) * TILE_SIZE;
    if (bot.superCharge >= 1 && !isRunner && dist <= 3.6 * TILE_SIZE) {
      this.decision.wantSuper = true;
    } else if (
      !isRunner &&
      bot.gadget.cooldown <= 0 &&
      dist > 2.0 * TILE_SIZE &&
      dist <= 4.5 * TILE_SIZE
    ) {
      this.decision.wantGadget = true;
    } else if (dist <= attackReach && bot.ammo >= 1 && bot.fireCooldown <= 0) {
      this.decision.wantAttack = true;
    }
    return State.SUCCEEDED;
  }

  private actDodgeHazard(): State {
    const bot = this.currentBot;
    const escapePos = this.currentDanger.escapePos ?? this.getSafestSpawnPos(bot);
    const path = this.requestBotPath(bot, escapePos, true);

    this.decision.steering = {
      mode: 'seek',
      path,
      targetPos: escapePos,
      fleePos: this.currentDanger.fleeCenter,
    };
    this.decision.targetPos = escapePos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = 'dodge_hazard';
    this.currentActiveNode = 'dodge';

    // Defensive Flash out of critical AOE telegraphs (Hazard Cluster, Gravity Well, etc.)
    if (
      this.currentDanger.critical &&
      bot.flashCooldown <= 0 &&
      bot.hp / Math.max(1, bot.maxHp) < 0.78 &&
      Math.random() < this.profile.flashChance
    ) {
      this.decision.aimAngle = Math.atan2(escapePos.y - bot.y, escapePos.x - bot.x);
      this.decision.wantFlash = true;
      return State.SUCCEEDED;
    }

    // Also allow defensive emergency gadgets while dodging (e.g. Global Heal, Bulwark, Concussion)
    if (this.tryDefensiveGadget(bot, this.currentTarget)) {
      return State.SUCCEEDED;
    }

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, false);
    }

    return State.SUCCEEDED;
  }

  private actRetreat(): State {
    const bot = this.currentBot;
    const safePos = this.findRetreatDestination(this.currentMatch, bot);
    const path = this.requestBotPath(bot, safePos);

    this.decision.steering = {
      mode: 'arrive',
      path,
      targetPos: safePos,
      fleePos: this.currentTarget ? { x: this.currentTarget.x, y: this.currentTarget.y } : null,
      arriveTolerance: 18,
    };
    this.decision.targetPos = safePos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = 'retreat';
    this.currentActiveNode = 'retreat';

    const nearestDist = this.currentTarget
      ? Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y)
      : Infinity;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);

    // Defensive gadgets while retreating (Global Heal, Bulwark, Concussion, Adrenaline, Lucky Draw)
    if (this.tryDefensiveGadget(bot, this.currentTarget)) {
      return State.SUCCEEDED;
    }

    // Defensive Super when low HP and threatened
    if (
      bot.superCharge >= 1 &&
      Math.random() < this.profile.superChance &&
      (bot.classId === 'medic' ||
        (bot.classId === 'assassin' && hpRatio < 0.45 && nearestDist < 6.0 * TILE_SIZE) ||
        (nearestDist < 5 * TILE_SIZE &&
          (bot.classId === 'mech' || bot.classId === 'jester' || bot.classId === 'brawler')))
    ) {
      this.decision.aimAngle = Math.atan2(safePos.y - bot.y, safePos.x - bot.x);
      this.decision.wantSuper = true;
      return State.SUCCEEDED;
    }

    // Defensive Flash away from close pursuer
    if (
      nearestDist < 190 &&
      bot.flashCooldown <= 0 &&
      hpRatio < 0.34 &&
      Math.random() < this.profile.flashChance
    ) {
      this.decision.aimAngle = Math.atan2(safePos.y - bot.y, safePos.x - bot.x);
      this.decision.wantFlash = true;
      return State.SUCCEEDED;
    }

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, false);
    }

    return State.SUCCEEDED;
  }

  private actHealAlly(): State {
    const bot = this.currentBot;
    const ally = this.currentInjuredAlly;
    if (!ally) return State.FAILED;

    const classDef = getClassDef(bot.classId);
    const dist = Math.hypot(ally.x - bot.x, ally.y - bot.y);
    const maxRangePx = classDef.rangeTiles * TILE_SIZE;
    const hasLos = this.hasBotLos(bot, ally, 6);

    // Move to ~3.6 tiles from injured ally while staying clear of close melee threats
    let movePos: Vec2 = { x: ally.x, y: ally.y };
    if (dist < 4.6 * TILE_SIZE && hasLos) {
      const ang = Math.atan2(bot.y - ally.y, bot.x - ally.x);
      const desiredPos = {
        x: ally.x + Math.cos(ang) * 3.4 * TILE_SIZE,
        y: ally.y + Math.sin(ang) * 3.4 * TILE_SIZE,
      };
      if (this.pathfinder.isWalkableWorld(desiredPos.x, desiredPos.y, 18)) {
        movePos = desiredPos;
      }
    }

    const closeThreat =
      this.currentTarget &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) <
        (isMeleeThreat(this.currentTarget) ? 4.2 : 3.0) * TILE_SIZE
        ? { x: this.currentTarget.x, y: this.currentTarget.y }
        : null;

    const path = this.requestBotPath(bot, movePos);
    this.decision.steering = {
      mode: closeThreat ? 'flee' : dist <= 4.0 * TILE_SIZE && hasLos ? 'arrive' : 'seek',
      path,
      targetPos: movePos,
      fleePos: closeThreat,
      arriveTolerance: 24,
    };
    this.decision.targetPos = { x: ally.x, y: ally.y };
    this.decision.targetId = ally.id;
    this.decision.intent = 'heal_ally';
    this.currentActiveNode = 'heal_ally';

    // Smart Medic gadgets directly inside heal_ally!
    if (this.tryDefensiveGadget(bot, this.currentTarget)) {
      return State.SUCCEEDED;
    }

    // Heal Drone Super if ally is seriously hurt or multiple allies hurt
    if (
      bot.superCharge >= 1 &&
      dist <= 4.5 * TILE_SIZE &&
      (ally.hp / Math.max(1, ally.maxHp) < 0.58 ||
        this.countInjuredAllies(this.currentMatch, bot) >= 2) &&
      Math.random() < this.profile.superChance
    ) {
      this.decision.aimAngle = Math.atan2(ally.y - bot.y, ally.x - bot.x);
      this.decision.wantSuper = true;
      return State.SUCCEEDED;
    }

    // Fire Bio-Pulse Bolt into injured ally
    if (
      dist <= maxRangePx * 0.96 &&
      hasLos &&
      bot.ammo >= 1 &&
      bot.fireCooldown <= 0 &&
      this.fireGateTimer <= 0
    ) {
      const lead = this.computeAimAngle(bot, ally, classDef.projectileSpeed ?? 640);
      this.decision.aimAngle = lead;
      this.decision.wantAttack = true;
      this.fireGateTimer =
        Math.max(
          classDef.attackCooldownSec,
          classDef.attackCooldownSec * this.profile.fireDelayMultiplier
        ) + this.profile.firePauseSec;
    }

    return State.SUCCEEDED;
  }

  private actGrabOvercharge(): State {
    const bot = this.currentBot;
    const node = this.currentOvercharge;
    if (!node) return State.FAILED;

    const goalPos: Vec2 = { x: node.x, y: node.y };
    const navGoal = this.maybeDetourViaJumpPad(this.currentMatch, bot, goalPos);
    const path = this.requestBotPath(bot, navGoal);

    this.decision.steering = {
      mode: 'seek',
      path,
      targetPos: navGoal,
      fleePos: null,
    };
    this.decision.targetPos = goalPos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = 'grab_overcharge';
    this.currentActiveNode = 'overcharge';

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, true);
    } else {
      this.decision.aimAngle = Math.atan2(navGoal.y - bot.y, navGoal.x - bot.x);
    }

    return State.SUCCEEDED;
  }

  private actGrabSupplyDrop(): State {
    const bot = this.currentBot;
    const drop = this.currentSupplyDrop;
    if (!drop) return State.FAILED;

    const goalPos: Vec2 = { x: drop.x, y: drop.y };
    const path = this.requestBotPath(bot, goalPos);

    this.decision.steering = {
      mode: 'seek',
      path,
      targetPos: goalPos,
      fleePos: null,
    };
    this.decision.targetPos = goalPos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = drop.kind === 'medkit' ? 'grab_medkit_drop' : 'grab_overcharge_drop';
    this.currentActiveNode = 'supply_drop';

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, true);
    } else {
      this.decision.aimAngle = Math.atan2(goalPos.y - bot.y, goalPos.x - bot.x);
    }
    return State.SUCCEEDED;
  }

  private actContestControl(): State {
    const bot = this.currentBot;
    const match = this.currentMatch;
    const cz = match.controlZone;
    if (!cz) return State.FAILED;

    const slotPos = this.computeControlZoneSlot(match, bot, cz.x, cz.y, cz.radius);
    const navGoal = this.maybeDetourViaJumpPad(match, bot, slotPos);
    const distToSlot = Math.hypot(navGoal.x - bot.x, navGoal.y - bot.y);
    const path = this.requestBotPath(bot, navGoal);

    // Check if a close melee enemy is pressuring a squishy bot inside the zone
    let fleePos: Vec2 | null = null;
    const isBackliner =
      bot.classId === 'hunter' ||
      bot.classId === 'medic' ||
      bot.classId === 'hazard' ||
      bot.classId === 'glitcher';
    if (
      isBackliner &&
      this.currentTarget &&
      isMeleeThreat(this.currentTarget) &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 3.4 * TILE_SIZE
    ) {
      fleePos = { x: this.currentTarget.x, y: this.currentTarget.y };
    }

    const insideZone = Math.hypot(bot.x - cz.x, bot.y - cz.y) <= cz.radius * 0.96;
    const settledInZone = insideZone && distToSlot < 34 && !fleePos && !this.currentTarget;
    this.decision.steering = {
      mode: fleePos ? 'flee' : settledInZone ? 'hold' : insideZone && distToSlot < 36 ? 'arrive' : 'seek',
      path,
      targetPos: navGoal,
      fleePos,
      strafeSign: insideZone && this.currentTarget ? this.strafeSign : 0,
      strafeWeight: insideZone && this.currentTarget ? 0.38 : 0,
      arriveTolerance: 30,
    };
    this.decision.targetPos = slotPos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = cz.overtime
      ? 'control_overtime'
      : cz.contested
        ? 'control_contest'
        : 'control_capture';
    this.currentActiveNode = 'contest_control';

    // Lay mines / barriers / burn fields on the zone even before firing
    if (this.tryObjectiveGadget(bot, cz.x, cz.y)) {
      return State.SUCCEEDED;
    }

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, true);
    } else {
      const lookY = bot.team === 'blue' ? cz.y - 3 * TILE_SIZE : cz.y + 3 * TILE_SIZE;
      this.decision.aimAngle = Math.atan2(lookY - bot.y, cz.x - bot.x);
    }

    return State.SUCCEEDED;
  }

  private actContestCore(): State {
    const bot = this.currentBot;
    const match = this.currentMatch;
    const enemyCountdown =
      bot.team === 'blue' ? match.redCountdownTimer : match.blueCountdownTimer;

    // If enemy team is counting down, prioritize hunting their top core carrier
    if (enemyCountdown > 0) {
      const carrier = this.findTopEnemyCoreCarrier(match, bot);
      if (carrier) {
        this.engageTarget(bot, carrier, 'contest_core_hunt');
        this.currentActiveNode = 'contest_core';
        return State.SUCCEEDED;
      }
    }

    const goalPos: Vec2 = this.currentCore
      ? { x: this.currentCore.x, y: this.currentCore.y }
      : tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);

    const navGoal = this.maybeDetourViaJumpPad(match, bot, goalPos);
    const path = this.requestBotPath(bot, navGoal);
    const dist = Math.hypot(navGoal.x - bot.x, navGoal.y - bot.y);

    this.decision.steering = {
      mode: this.currentCore ? 'seek' : 'arrive',
      path,
      targetPos: navGoal,
      fleePos: null,
      strafeSign: dist < 4.5 * TILE_SIZE ? this.strafeSign : 0,
      strafeWeight: dist < 4.5 * TILE_SIZE ? 0.25 : 0,
    };
    this.decision.targetPos = goalPos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = this.currentCore ? 'collect_core' : 'contest_core';
    this.currentActiveNode = 'contest_core';

    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, true);
    } else {
      this.decision.aimAngle = Math.atan2(navGoal.y - bot.y, navGoal.x - bot.x);
    }

    return State.SUCCEEDED;
  }

  private actBushAmbush(): State {
    const bot = this.currentBot;
    const bushPos = this.ambushBushPos;
    if (!bushPos) return State.FAILED;

    const classDef = getClassDef(bot.classId);
    const target = this.currentTarget;

    if (target) {
      const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
      const triggerRangePx =
        classDef.rangeTiles <= 3.5
          ? classDef.rangeTiles * TILE_SIZE * 1.25
          : Math.min(classDef.rangeTiles, 6.5) * TILE_SIZE;

      if (bot.inBush && dist <= triggerRangePx) {
        this.ambushBushPos = null;
        this.ambushCooldown = 7.5;
        this.engageTarget(bot, target, 'bush_ambush_strike');
        this.currentActiveNode = 'bush_ambush';
        return State.SUCCEEDED;
      }
    }

    const distToBush = Math.hypot(bushPos.x - bot.x, bushPos.y - bot.y);
    const path = distToBush > 20 ? this.requestBotPath(bot, bushPos) : [];

    this.decision.steering = {
      mode: distToBush <= 18 ? 'hold' : 'arrive',
      path,
      targetPos: bushPos,
      fleePos: null,
      arriveTolerance: 10,
    };
    this.decision.targetPos = bushPos;
    this.decision.targetId = target?.id ?? null;
    this.decision.intent = 'bush_ambush';
    this.currentActiveNode = 'bush_ambush';
    this.decision.aimAngle = target
      ? Math.atan2(target.y - bot.y, target.x - bot.x)
      : Math.atan2(
          tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y).y - bot.y,
          tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y).x - bot.x
        );

    return State.SUCCEEDED;
  }

  private actCombatEngage(): State {
    const bot = this.currentBot;
    this.currentActiveNode = 'combat_engage';

    if (this.currentTarget) {
      this.engageTarget(bot, this.currentTarget, 'combat_engage');
      return State.SUCCEEDED;
    }

    const patrolGoal =
      this.lastKnownEnemyPos && this.lastKnownEnemyAge < 3.5
        ? this.lastKnownEnemyPos
        : this.getDefaultAdvanceTarget(this.currentMatch, bot);

    const navGoal = this.maybeDetourViaJumpPad(this.currentMatch, bot, patrolGoal);
    const path = this.requestBotPath(bot, navGoal);
    this.decision.steering = {
      mode: 'arrive',
      path,
      targetPos: navGoal,
      fleePos: null,
      arriveTolerance: 28,
    };
    this.decision.targetPos = patrolGoal;
    this.decision.targetId = null;
    this.decision.intent = 'patrol_advance';
    this.decision.aimAngle = Math.atan2(navGoal.y - bot.y, navGoal.x - bot.x);

    return State.SUCCEEDED;
  }

  // ==================== Combat & Role-Authentic Micro ====================

  private engageTarget(bot: BrawlerState, target: BrawlerState, intentLabel: string): void {
    const classDef = getClassDef(bot.classId);
    const maxRangePx = classDef.rangeTiles * TILE_SIZE;
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;
    const dist = Math.hypot(dx, dy);

    const scopeWallPierce = bot.gadgetId === 'hunter_scope' && bot.gadget.active;
    const hasLos =
      classDef.aimType === 'lob' ||
      scopeWallPierce ||
      this.hasBotLos(bot, target, 4);

    // Determine optimal engagement range per class archetype
    let minPreferredPx: number;
    let maxPreferredPx: number;
    let strafeWeight = 0.35;
    const targetIsMelee = isMeleeThreat(target);

    switch (bot.classId) {
      case 'brawler':
      case 'mech':
      case 'assassin': {
        const hordeReachMult =
          this.currentMatch.config.mode === 'horde' && bot.classId === 'brawler' ? 1.18 : 1.0;
        minPreferredPx = 0;
        maxPreferredPx = maxRangePx * 0.78 * hordeReachMult;
        strafeWeight = bot.classId === 'assassin' ? 0.3 : 0.2;
        break;
      }
      case 'hunter':
        minPreferredPx = (targetIsMelee ? 6.2 : 5.2) * TILE_SIZE;
        maxPreferredPx = Math.min(classDef.rangeTiles, 9.5) * TILE_SIZE * 0.92;
        strafeWeight = 0.44;
        break;
      case 'hazard':
        minPreferredPx = (targetIsMelee ? 4.4 : 3.6) * TILE_SIZE;
        maxPreferredPx = 6.0 * TILE_SIZE;
        strafeWeight = 0.3;
        break;
      case 'jester':
        if (bot.jesterMode === 'slash') {
          minPreferredPx = 0;
          maxPreferredPx = 2.6 * TILE_SIZE;
          strafeWeight = 0.25;
        } else if (bot.jesterMode === 'shotgun') {
          minPreferredPx = 0;
          maxPreferredPx = 3.0 * TILE_SIZE;
          strafeWeight = 0.3;
        } else {
          minPreferredPx = 4.2 * TILE_SIZE;
          maxPreferredPx = 6.2 * TILE_SIZE;
          strafeWeight = 0.42;
        }
        break;
      default:
        // medic, glitcher
        minPreferredPx = (targetIsMelee ? 4.6 : 3.6) * TILE_SIZE;
        maxPreferredPx = maxRangePx * 0.85;
        strafeWeight = 0.4;
        break;
    }

    // In Horde mode, Blue bots kite harder when multiple zombies swarm close,
    // and Solo/Duo (teamSize <= 2) bots weave out between reloads against Brutes/Bosses!
    if (this.currentMatch.config.mode === 'horde' && !bot.isZombie) {
      const nearbyZombies = this.countEnemiesWithin(this.currentMatch, bot, 3.6 * TILE_SIZE);
      if (nearbyZombies >= 2 && bot.classId !== 'mech') {
        minPreferredPx = Math.max(minPreferredPx, 4.4 * TILE_SIZE);
      }
      if (
        this.currentMatch.config.teamSize <= 2 &&
        (target.zombieArchetype === 'boss' || target.zombieArchetype === 'brute')
      ) {
        if (bot.classId === 'hunter' || bot.classId === 'medic' || bot.classId === 'hazard' || bot.classId === 'glitcher') {
          minPreferredPx = Math.max(minPreferredPx, 5.4 * TILE_SIZE);
        } else if (bot.ammo < 1) {
          // Melee/assassin momentarily backs out while reloading instead of face-tanking Boss slams
          minPreferredPx = Math.max(minPreferredPx, 2.8 * TILE_SIZE);
        }
      }
    }

    let moveGoal: Vec2 = { x: target.x, y: target.y };
    let fleePos: Vec2 | null = null;
    let mode: 'seek' | 'arrive' | 'flee' = 'seek';

    if (dist < minPreferredPx && hasLos) {
      // Role-authentic kiting away from melee divers / swarms
      mode = 'flee';
      fleePos = { x: target.x, y: target.y };
      const awayAngle = Math.atan2(bot.y - target.y, bot.x - target.x);
      moveGoal = this.clampWalkableGoal(
        bot.x + Math.cos(awayAngle) * 3.2 * TILE_SIZE,
        bot.y + Math.sin(awayAngle) * 3.2 * TILE_SIZE,
        bot
      );

      // Defensive kite Flash for Snipers/Medics/Bombers when melee gets right in their face
      if (
        targetIsMelee &&
        dist < 2.2 * TILE_SIZE &&
        bot.flashCooldown <= 0 &&
        Math.random() < this.profile.flashChance * 0.85
      ) {
        this.decision.aimAngle = awayAngle;
        this.decision.wantFlash = true;
      }
    } else if (dist <= maxPreferredPx && hasLos) {
      // In sweet spot: hold/strafe around optimal range
      mode = 'arrive';
      const angleFromTarget = Math.atan2(bot.y - target.y, bot.x - target.x);
      const idealRadius = (minPreferredPx + maxPreferredPx) * 0.5;
      moveGoal = this.clampWalkableGoal(
        target.x + Math.cos(angleFromTarget + this.strafeSign * 0.35) * idealRadius,
        target.y + Math.sin(angleFromTarget + this.strafeSign * 0.35) * idealRadius,
        bot
      );
    } else {
      // Advance into range — melee/assassins aggressively use Jump Pads & flank bushes to break sniper sightlines
      mode = 'seek';
      moveGoal = this.maybeDetourViaJumpPad(this.currentMatch, bot, { x: target.x, y: target.y });
    }

    const path = this.requestBotPath(bot, moveGoal);

    this.decision.steering = {
      mode,
      path,
      targetPos: moveGoal,
      fleePos,
      strafeSign: hasLos && dist <= maxRangePx ? this.strafeSign : 0,
      strafeWeight: hasLos && dist <= maxRangePx ? strafeWeight : 0,
      arriveTolerance: 20,
    };
    this.decision.targetPos = { x: target.x, y: target.y };
    this.decision.targetId = target.id;
    this.decision.intent = intentLabel;

    // Offensive Flash gap-close for melee/assassin onto squishy backliners or low-HP targets
    if (
      !this.decision.wantFlash &&
      (bot.classId === 'brawler' || bot.classId === 'mech' || bot.classId === 'assassin') &&
      bot.flashCooldown <= 0 &&
      dist > 2.3 * TILE_SIZE &&
      dist <= 4.4 * TILE_SIZE &&
      (target.hp < 2400 ||
        target.classId === 'hunter' ||
        target.classId === 'hazard' ||
        target.classId === 'medic') &&
      bot.hp / Math.max(1, bot.maxHp) > 0.42 &&
      Math.random() < this.profile.flashChance * 0.85
    ) {
      this.decision.aimAngle = Math.atan2(dy, dx);
      this.decision.wantFlash = true;
    }

    this.tryFireAtTarget(bot, target, true);
  }

  private tryFireAtTarget(
    bot: BrawlerState,
    target: BrawlerState,
    allowOffensiveSuper: boolean
  ): void {
    if (this.reactionTimer > 0) return;

    const classDef = getClassDef(bot.classId);
    const cappedRangeTiles =
      bot.classId === 'hunter' ? Math.min(classDef.rangeTiles, 9.5) : classDef.rangeTiles;
    const maxRangePx = cappedRangeTiles * TILE_SIZE;
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;
    const dist = Math.hypot(dx, dy);

    const isLobber = classDef.aimType === 'lob' || classDef.aimType === 'mine';
    const scopeWallPierce = bot.gadgetId === 'hunter_scope' && bot.gadget.active;
    const hasLos = isLobber || scopeWallPierce || this.hasBotLos(bot, target, 4);
    const targetProtected = target.spawnProtectTimer > 0 || target.spawnShieldTimer > 0;

    // 1. Evaluate all 24 gadgets with tailored aim lead
    if (this.shouldUseGadget(bot, target, dist, hasLos, targetProtected)) {
      const gadgetSpeed = GADGET_PROJECTILE_SPEEDS[bot.gadgetId] ?? classDef.projectileSpeed;
      this.decision.aimAngle = this.computeAimAngle(bot, target, gadgetSpeed);
      this.decision.wantGadget = true;
      return;
    }

    // 2. Evaluate offensive Super
    const superCapPx = bot.classId === 'hunter' ? 10.5 * TILE_SIZE : maxRangePx * 1.3;
    if (
      allowOffensiveSuper &&
      !targetProtected &&
      bot.superCharge >= 1 &&
      dist <= superCapPx &&
      Math.random() < this.profile.superChance
    ) {
      if (this.shouldCastOffensiveSuper(bot, target, dist)) {
        this.decision.aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);
        this.decision.wantSuper = true;
        return;
      }
    }

    // 3. Determine effective primary attack range
    let effectiveRange: number;
    if (bot.classId === 'hunter') {
      effectiveRange = scopeWallPierce ? 11.0 * TILE_SIZE : maxRangePx;
    } else if (bot.classId === 'jester') {
      effectiveRange =
        bot.jesterMode === 'slash'
          ? 3.1 * TILE_SIZE
          : bot.jesterMode === 'shotgun'
            ? 4.0 * TILE_SIZE
            : 7.0 * TILE_SIZE;
    } else if (
      classDef.aimType === 'cone' ||
      classDef.aimType === 'cleave' ||
      classDef.aimType === 'dash'
    ) {
      const hordeReachMult =
        this.currentMatch.config.mode === 'horde' && bot.classId === 'brawler' ? 1.18 : 1.0;
      effectiveRange = maxRangePx * 0.96 * hordeReachMult;
    } else {
      effectiveRange = maxRangePx;
    }

    if (dist > effectiveRange) return;

    this.decision.aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);

    // Don't waste ammo into spawn-shielded targets unless holding full ammo up close
    if (targetProtected && (dist > 2.5 * TILE_SIZE || bot.ammo < bot.maxAmmo - 0.25)) {
      return;
    }

    // While Mech Damage Bank is actively banking, Mech cannot auto-attack (wait for discharge)
    if (bot.gadgetId === 'mech_damagebank' && bot.gadget.active) {
      return;
    }

    if (
      hasLos &&
      bot.ammo >= 1 &&
      bot.fireCooldown <= 0 &&
      this.fireGateTimer <= 0
    ) {
      this.decision.wantAttack = true;
      this.fireGateTimer =
        Math.max(
          classDef.attackCooldownSec,
          classDef.attackCooldownSec * this.profile.fireDelayMultiplier
        ) + this.profile.firePauseSec;
    }
  }

  /**
   * Triggers defensive or team-wide gadgets even when retreating, dodging, or healing.
   */
  private tryDefensiveGadget(bot: BrawlerState, target: BrawlerState | null): boolean {
    const g = bot.gadget;
    if (!bot.alive || bot.stunTimer > 0) return false;
    if (g.cooldown > 0) return false;

    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    const dist = target ? Math.hypot(target.x - bot.x, target.y - bot.y) : Infinity;

    switch (bot.gadgetId) {
      case 'medic_globalheal': {
        const match = this.currentMatch;
        let injuredCount = 0;
        let criticalAlly = hpRatio < 0.48;
        for (let i = 0; i < match.brawlers.length; i++) {
          const a = match.brawlers[i];
          if (!a.alive || a.team !== bot.team) continue;
          const r = a.hp / Math.max(1, a.maxHp);
          if (r < 0.72) injuredCount++;
          if (r < 0.42) criticalAlly = true;
        }
        if (criticalAlly || injuredCount >= 2) {
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'medic_nanobarrier': {
        if (
          this.countInjuredAllies(this.currentMatch, bot) >= 1 ||
          (hpRatio < 0.65 && dist < 5.5 * TILE_SIZE)
        ) {
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'hazard_concussion': {
        if (target && dist < 2.5 * TILE_SIZE) {
          this.decision.aimAngle = Math.atan2(target.y - bot.y, target.x - bot.x);
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'mech_bulwark': {
        if (target && hpRatio < 0.78 && dist < 6.5 * TILE_SIZE) {
          this.decision.aimAngle = Math.atan2(target.y - bot.y, target.x - bot.x);
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'mech_damagebank': {
        if (g.active && target && dist < 8.8 * TILE_SIZE && this.hasBotLos(bot, target, 4)) {
          if (g.charge >= 420 || g.activeTimer <= 1.2 || target.hp <= Math.max(300, g.charge) * 1.15) {
            this.decision.aimAngle = this.computeAimAngle(bot, target, 900);
            this.decision.wantGadget = true;
            return true;
          }
        }
        return false;
      }
      case 'brawler_adrenaline': {
        if (hpRatio < 0.4 && dist < 4.5 * TILE_SIZE && Math.random() < this.profile.gadgetChance) {
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'jester_luckydraw': {
        if (hpRatio < 0.45 && Math.random() < this.profile.gadgetChance) {
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      case 'hunter_mines': {
        if (target && dist < 3.6 * TILE_SIZE && this.canPlantMineSafely(bot)) {
          this.decision.wantGadget = true;
          return true;
        }
        return false;
      }
      default:
        return false;
    }
  }

  /**
   * Triggers area-control gadgets on/around objectives (Control Zone, Core Pit).
   */
  private tryObjectiveGadget(bot: BrawlerState, objX: number, objY: number): boolean {
    const g = bot.gadget;
    if (!bot.alive || bot.stunTimer > 0 || g.cooldown > 0) return false;
    const distObj = Math.hypot(objX - bot.x, objY - bot.y);

    if (bot.gadgetId === 'hunter_mines' && distObj < 3.2 * TILE_SIZE && this.canPlantMineSafely(bot)) {
      this.decision.wantGadget = true;
      return true;
    }
    if (
      bot.gadgetId === 'medic_nanobarrier' &&
      distObj < 3.0 * TILE_SIZE &&
      this.countNearbyAllies(this.currentMatch, bot, 3.8 * TILE_SIZE) >= 1 &&
      this.currentTarget !== null
    ) {
      this.decision.wantGadget = true;
      return true;
    }
    return false;
  }

  /**
   * Smart context-aware triggers for all 24 gadgets, scaled by bot difficulty.
   */
  private shouldUseGadget(
    bot: BrawlerState,
    target: BrawlerState | null,
    dist: number,
    hasLos: boolean,
    targetProtected: boolean
  ): boolean {
    const g = bot.gadget;
    if (!bot.alive || bot.stunTimer > 0) return false;
    if (g.cooldown > 0) return false;

    // 2-press Mech Damage Bank: handle Press 2 (discharge) deterministically with zero random gate!
    if (bot.gadgetId === 'mech_damagebank') {
      if (g.active) {
        if (!target || targetProtected || dist > 8.8 * TILE_SIZE || !hasLos) {
          // If about to expire with stored damage, discharge toward nearest enemy even at edge
          if (g.activeTimer <= 0.65 && g.charge >= 200 && target && !targetProtected) {
            return true;
          }
          return false;
        }
        const potentialDmg = Math.max(300, Math.min(3500, g.charge));
        return (
          g.charge >= 520 ||
          g.activeTimer <= 1.25 ||
          target.hp <= potentialDmg * 1.15 ||
          bot.hp < bot.maxHp * 0.35
        );
      }
      // Press 1: start banking only when actively taking pressure and not already executing a kill
      if (!target || targetProtected) return false;
      if (target.hp < 1200 && dist < 2.8 * TILE_SIZE) return false; // just finish them with cleave
      return (
        dist < 5.8 * TILE_SIZE &&
        bot.hp < bot.maxHp * 0.9 &&
        Math.random() < this.profile.gadgetChance * 0.7
      );
    }

    // Difficulty-scaled decision cadence (Hard bots execute promptly; Easy bots occasionally miss windows)
    if (Math.random() > this.profile.gadgetChance * 0.55) return false;

    switch (bot.gadgetId) {
      // --- Fighter ---
      case 'brawler_grapple':
        return (
          target !== null &&
          !targetProtected &&
          hasLos &&
          target.shieldHp <= 0 &&
          target.shieldTimer <= 0 &&
          dist > 2.2 * TILE_SIZE &&
          dist < 7.2 * TILE_SIZE
        );
      case 'brawler_wavebreak':
        return (
          target !== null &&
          !targetProtected &&
          dist > 3.2 * TILE_SIZE &&
          dist < 10.6 * TILE_SIZE &&
          this.hasBotWallOnlyLos(bot, target)
        );
      case 'brawler_adrenaline':
        return (
          target !== null &&
          !targetProtected &&
          dist > 1.8 * TILE_SIZE &&
          dist < 5.5 * TILE_SIZE
        );

      // --- Tank ---
      case 'mech_bulwark':
        return target !== null && bot.hp < bot.maxHp * 0.8 && dist < 6.0 * TILE_SIZE;
      case 'mech_taunt':
        return (
          target !== null &&
          !targetProtected &&
          dist < 4.7 * TILE_SIZE &&
          (dist > 1.3 * TILE_SIZE || this.countEnemiesWithin(this.currentMatch, bot, 4.7 * TILE_SIZE) >= 2)
        );

      // --- Support ---
      case 'medic_globalheal':
        return (
          this.countInjuredAllies(this.currentMatch, bot) >= 1 ||
          bot.hp < bot.maxHp * 0.55
        );
      case 'medic_redgun':
        return (
          target !== null &&
          !targetProtected &&
          hasLos &&
          dist < 6.8 * TILE_SIZE &&
          (this.countInjuredAllies(this.currentMatch, bot) >= 1 || bot.hp < bot.maxHp * 0.75)
        );
      case 'medic_nanobarrier':
        return (
          this.countInjuredAllies(this.currentMatch, bot) >= 1 ||
          (this.countNearbyAllies(this.currentMatch, bot, 3.8 * TILE_SIZE) >= 1 && dist < 6.5 * TILE_SIZE)
        );

      // --- Rogue ---
      case 'assassin_dashfrenzy':
        return (
          target !== null &&
          !targetProtected &&
          bot.ammo >= 2 &&
          dist > 1.4 * TILE_SIZE &&
          dist < 5.6 * TILE_SIZE
        );
      case 'assassin_poisonfrenzy':
        return (
          target !== null &&
          !targetProtected &&
          dist < 4.4 * TILE_SIZE &&
          (target.maxHp >= 4500 || bot.ammo >= 2)
        );
      case 'assassin_toxicflask':
        return (
          target !== null &&
          !targetProtected &&
          dist > 2.0 * TILE_SIZE &&
          dist < 6.0 * TILE_SIZE
        );

      // --- Sniper ---
      case 'hunter_mines':
        return (
          this.canPlantMineSafely(bot) &&
          (dist < 4.5 * TILE_SIZE ||
            Math.hypot(
              bot.x - tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y).x,
              bot.y - tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y).y
            ) < 4.5 * TILE_SIZE)
        );
      case 'hunter_scope':
        return (
          target !== null &&
          !targetProtected &&
          dist < 10.6 * TILE_SIZE &&
          (!hasLos || dist > 5.0 * TILE_SIZE)
        );
      case 'hunter_spotter':
        return (
          target !== null &&
          !targetProtected &&
          hasLos &&
          dist > 2.8 * TILE_SIZE &&
          dist < 9.8 * TILE_SIZE
        );

      // --- AOE Bomber ---
      case 'hazard_concussion':
        return target !== null && !targetProtected && dist < 2.6 * TILE_SIZE;
      case 'hazard_burnmode':
        return target !== null && !targetProtected && dist < 3.6 * TILE_SIZE;
      case 'hazard_thermite':
        return (
          target !== null &&
          !targetProtected &&
          dist > 2.0 * TILE_SIZE &&
          dist < 7.3 * TILE_SIZE
        );

      // --- Trickster ---
      case 'jester_luckydraw':
        return bot.hp < bot.maxHp * 0.72 || (target !== null && !targetProtected && dist < 4.5 * TILE_SIZE);
      case 'jester_mirrorshot':
        return (
          target !== null &&
          !targetProtected &&
          hasLos &&
          dist > 2.2 * TILE_SIZE &&
          dist < 7.6 * TILE_SIZE
        );
      case 'jester_twinchaos':
        return (
          target !== null &&
          !targetProtected &&
          bot.ammo >= 2 &&
          dist < 6.5 * TILE_SIZE
        );

      // --- Disruptor ---
      case 'glitcher_systemcrash':
        return target !== null && !targetProtected && dist < 5.7 * TILE_SIZE;
      case 'glitcher_datawipe': {
        let enemySuperSum = 0;
        for (let i = 0; i < this.currentMatch.brawlers.length; i++) {
          const e = this.currentMatch.brawlers[i];
          if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
          if (Math.hypot(e.x - bot.x, e.y - bot.y) <= 6.8 * TILE_SIZE) {
            enemySuperSum += e.superCharge;
          }
        }
        return enemySuperSum >= 0.55;
      }
      case 'glitcher_firewall':
        return (
          target !== null &&
          !targetProtected &&
          dist > 2.6 * TILE_SIZE &&
          dist < 7.2 * TILE_SIZE &&
          !isMeleeThreat(target)
        );

      default:
        return false;
    }
  }

  private canPlantMineSafely(bot: BrawlerState): boolean {
    const g = bot.gadget;
    if (g.charges <= 0 || g.chargeRegen > 0) return false;
    const zones = this.currentMatch.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.team === bot.team && z.type === 'gadget_mine') {
        if (Math.hypot(z.x - bot.x, z.y - bot.y) < 1.8 * TILE_SIZE) {
          return false;
        }
      }
    }
    return true;
  }

  private shouldCastOffensiveSuper(
    bot: BrawlerState,
    _target: BrawlerState,
    dist: number
  ): boolean {
    switch (bot.classId) {
      case 'brawler':
        return dist <= 3.3 * TILE_SIZE;
      case 'mech':
        return dist <= 3.9 * TILE_SIZE;
      case 'assassin':
        return dist <= 4.3 * TILE_SIZE;
      case 'hunter':
        return dist <= 10.5 * TILE_SIZE;
      case 'hazard':
        return dist <= 7.5 * TILE_SIZE;
      case 'jester':
        return dist <= 4.5 * TILE_SIZE;
      case 'glitcher':
        return dist <= 7.5 * TILE_SIZE;
      case 'medic':
        return bot.hp / Math.max(1, bot.maxHp) < 0.65;
    }
  }

  /**
   * 2-step iterative intercept lead prediction (Hard bots accurately track moving targets).
   */
  private computeAimAngle(
    bot: BrawlerState,
    target: BrawlerState,
    projectileSpeed?: number
  ): number {
    let aimX = target.x;
    let aimY = target.y;

    if (projectileSpeed && projectileSpeed > 0 && this.profile.aimLeadFactor > 0) {
      const lead = this.profile.aimLeadFactor;
      const d1 = Math.hypot(target.x - bot.x, target.y - bot.y);
      const t1 = Math.min(0.85, d1 / projectileSpeed);
      aimX = target.x + target.vx * t1 * lead;
      aimY = target.y + target.vy * t1 * lead;

      // Second refinement pass on Normal/Hard for fast moving targets
      if (lead >= 0.65) {
        const d2 = Math.hypot(aimX - bot.x, aimY - bot.y);
        const t2 = Math.min(0.85, d2 / projectileSpeed);
        aimX = target.x + target.vx * t2 * lead;
        aimY = target.y + target.vy * t2 * lead;
      }
    }

    const baseAngle = Math.atan2(aimY - bot.y, aimX - bot.x);
    const spread = (Math.random() * 2 - 1) * this.profile.aimSpreadRad;
    return baseAngle + spread;
  }

  // ==================== Spatial / Tactical Queries ====================

  /**
   * Checks if taking a nearby ready Jump Pad dramatically shortens travel toward `finalGoal`
   * without landing directly inside a lethal enemy hazard zone.
   */
  private maybeDetourViaJumpPad(match: MatchState, bot: BrawlerState, finalGoal: Vec2): Vec2 {
    const pads = match.jumpPads;
    if (!pads || pads.length === 0 || bot.isZombie) return finalGoal;

    // If already committed to a pad and it's still ready, keep steering onto it
    if (this.committedPadId) {
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i];
        if (p.id === this.committedPadId && p.cooldown <= 0) {
          return { x: p.x, y: p.y };
        }
      }
      this.committedPadId = null;
    }

    const directDist = Math.hypot(finalGoal.x - bot.x, finalGoal.y - bot.y);
    if (directDist < 6.8 * TILE_SIZE) return finalGoal;

    // Melee/flankers are extra eager to use Jump Pads to bypass sniper corridors
    const eagerBonus =
      bot.classId === 'assassin' || bot.classId === 'brawler' || bot.classId === 'mech'
        ? 1.15
        : 1.0;
    if (Math.random() > Math.min(1, this.profile.tacticalObjectChance * eagerBonus)) {
      return finalGoal;
    }

    let bestPad: JumpPadState | null = null;
    let bestSaving = 2.6 * TILE_SIZE; // must save at least 2.6 tiles of travel

    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad.cooldown > 0) continue;
      const distToPad = Math.hypot(pad.x - bot.x, pad.y - bot.y);
      if (distToPad > 4.6 * TILE_SIZE) continue;

      const distAfterJump = Math.hypot(finalGoal.x - pad.targetX, finalGoal.y - pad.targetY);
      const saving = directDist - (distToPad + distAfterJump);
      if (saving <= bestSaving) continue;

      if (this.isPositionInLethalHazard(match, bot, pad.targetX, pad.targetY)) continue;

      bestSaving = saving;
      bestPad = pad;
    }

    if (bestPad) {
      this.committedPadId = bestPad.id;
      this.padCommitTimer = 2.2;
      return { x: bestPad.x, y: bestPad.y };
    }

    return finalGoal;
  }

  private isPositionInLethalHazard(
    match: MatchState,
    bot: BrawlerState,
    x: number,
    y: number
  ): boolean {
    const zones = match.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.team === bot.team) continue;
      if (
        z.type === 'cluster_telegraph' ||
        z.type === 'gravity_well' ||
        z.type === 'gadget_burn_field' ||
        z.type === 'gadget_toxic_flask'
      ) {
        if (Math.hypot(x - z.x, y - z.y) <= z.radius + 16) return true;
      }
    }
    return false;
  }

  /**
   * Computes a spread-out tactical position inside the Control Zone so teammates
   * cover angles instead of clumping on a single pixel.
   */
  private computeControlZoneSlot(
    match: MatchState,
    bot: BrawlerState,
    cx: number,
    cy: number,
    radius: number
  ): Vec2 {
    const teamForwardDir = bot.team === 'blue' ? -1 : 1; // Blue pushes up (-Y), Red pushes down (+Y)
    // Assign deterministic distinct index (0, 1, 2) among alive teammates so teammates never clump on one slot
    let teamOrder = 0;
    let teamAlive = 0;
    for (let i = 0; i < match.brawlers.length; i++) {
      const b = match.brawlers[i];
      if (!b.alive || b.team !== bot.team) continue;
      if (b.id === bot.id) teamOrder = teamAlive;
      teamAlive++;
    }
    const laneOffset =
      teamAlive <= 1 ? 0 : teamOrder === 0 ? -1 : teamOrder === 1 ? 0 : 1;

    let radialFrac = 0.58;
    let yBias = 0;
    if (bot.classId === 'mech' || bot.classId === 'brawler') {
      // Tanks & Fighters hold the front edge of the zone to frontline & soak pressure
      radialFrac = 0.62;
      yBias = teamForwardDir * radius * 0.45;
    } else if (bot.classId === 'hunter' || bot.classId === 'medic' || bot.classId === 'hazard') {
      // Backliners hold the back edge inside the zone with clear sightlines
      radialFrac = 0.68;
      yBias = -teamForwardDir * radius * 0.45;
    } else {
      radialFrac = 0.55;
      yBias = teamForwardDir * radius * 0.14;
    }

    const rawX = cx + laneOffset * radius * radialFrac;
    const rawY = cy + yBias;
    if (this.pathfinder.isWalkableWorld(rawX, rawY, 18)) {
      return { x: rawX, y: rawY };
    }

    const tile = worldToTile(rawX, rawY);
    const safe = this.pathfinder.findNearestWalkableTile(tile.x, tile.y);
    const safeWorld = tileToWorldCenter(safe.x, safe.y);
    if (Math.hypot(safeWorld.x - cx, safeWorld.y - cy) <= radius * 1.05) {
      return safeWorld;
    }
    return { x: cx, y: cy };
  }

  private selectBestOvercharge(
    match: MatchState,
    bot: BrawlerState
  ): OverchargeNodeState | null {
    const nodes = match.overchargeNodes;
    if (!nodes || nodes.length === 0) return null;

    const isIntermission =
      match.config.mode === 'horde' && (match.horde?.intermissionTimer ?? 0) > 0;
    if (!isIntermission && Math.random() > this.profile.tacticalObjectChance) {
      return null;
    }

    const maxRangePx = (isIntermission ? 11.0 : this.profile.difficulty === 'hard' ? 8.2 : 6.4) * TILE_SIZE;
    let best: OverchargeNodeState | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node.active && node.respawnTimer > 1.2) continue;

      const dist = Math.hypot(node.x - bot.x, node.y - bot.y);
      if (dist > maxRangePx) continue;

      // Safety check: don't suicide into 2+ enemies guarding the node when low HP
      let enemyGuards = 0;
      for (let j = 0; j < match.brawlers.length; j++) {
        const e = match.brawlers[j];
        if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
        if (Math.hypot(e.x - node.x, e.y - node.y) < 3.0 * TILE_SIZE) {
          enemyGuards++;
        }
      }
      if (enemyGuards >= 2 && bot.hp / Math.max(1, bot.maxHp) < 0.65) continue;

      const score = 700 - dist - enemyGuards * 160 - (node.active ? 0 : node.respawnTimer * 180);
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }

    return best;
  }

  private selectBestSupplyDrop(
    match: MatchState,
    bot: BrawlerState
  ): SupplyDropState | null {
    const drops = match.horde?.supplyDrops;
    if (!drops || drops.length === 0) return null;

    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    const smallSquadBonus = match.config.teamSize <= 2 ? 3.0 : 0;
    const maxDistPx = ((hpRatio < 0.72 ? 10.5 : 7.0) + smallSquadBonus) * TILE_SIZE;
    let best: SupplyDropState | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < drops.length; i++) {
      const drop = drops[i];
      if (!drop.active) continue;
      if (drop.kind === 'medkit' && hpRatio > 0.92) continue;
      if (drop.kind === 'overcharge' && bot.overchargeTimer > 3.0) continue;

      const dist = Math.hypot(drop.x - bot.x, drop.y - bot.y);
      if (dist > maxDistPx) continue;

      const urgencyBonus = drop.ttl < 4.5 ? 180 : 0;
      const needBonus =
        (drop.kind === 'medkit' ? (1 - hpRatio) * 680 : 340) + urgencyBonus;
      const score = 700 + needBonus - dist;
      if (score > bestScore) {
        bestScore = score;
        best = drop;
      }
    }

    return best;
  }

  private assessDanger(match: MatchState, bot: BrawlerState): DangerAssessment {
    let dangerScore = 0;
    let critical = false;
    let repelX = 0;
    let repelY = 0;
    let worstHazardCenter: Vec2 | null = null;
    let worstScore = 0;

    // 1. Telegraphed Supers, Persistent AOE Zones, and Gadget Hazard Fields
    for (let i = 0; i < match.zones.length; i++) {
      const z = match.zones[i];
      if (z.team === bot.team) continue;

      // Invisible proximity mines are only visible to Neon Assassin
      if (z.type === 'gadget_mine' && bot.classId !== 'assassin') continue;

      const margin =
        z.type === 'boss_slam_telegraph'
          ? 36
          : z.type === 'gravity_well'
            ? 30
            : z.type === 'cluster_telegraph'
              ? 28
              : 22;
      const dangerRadius = z.radius + margin;
      const dx = bot.x - z.x;
      const dy = bot.y - z.y;
      const dist = Math.hypot(dx, dy);
      if (dist > dangerRadius) continue;

      let weight = 0.7;
      let isCriticalZone = false;
      if (z.type === 'cluster_telegraph') {
        weight = 1.15;
        isCriticalZone = true;
      } else if (z.type === 'gravity_well') {
        weight = 1.05;
        isCriticalZone = true;
      } else if (z.type === 'boss_slam_telegraph') {
        weight = 1.25;
        isCriticalZone = true;
      } else if (z.type === 'shock_mine' || z.type === 'gadget_mine') {
        weight = 0.88;
      } else if (z.type === 'gadget_burn_field' || z.type === 'gadget_toxic_flask' || z.type === 'cryo_napalm') {
        weight = 0.85;
        isCriticalZone = dist < z.radius * 0.7;
      } else if (z.type === 'whirlwind') {
        weight = 0.92;
        isCriticalZone = dist < z.radius * 0.85;
      } else if (z.type === 'cyber_box') {
        if (z.jesterOutcome === 'smoke_invis' || z.jesterOutcome === 'speed_heal') continue;
        weight = 0.85;
        isCriticalZone = dist < z.radius * 0.8;
      } else {
        continue;
      }

      const proximity = 1 - dist / dangerRadius;
      const zoneScore = weight * (0.65 + 0.55 * proximity);
      dangerScore += zoneScore;
      if (isCriticalZone) critical = true;

      if (zoneScore > worstScore) {
        worstScore = zoneScore;
        worstHazardCenter = { x: z.x, y: z.y };
      }

      const nx = dist > 1 ? dx / dist : Math.cos(bot.aimAngle + Math.PI);
      const ny = dist > 1 ? dy / dist : Math.sin(bot.aimAngle + Math.PI);
      repelX += nx * zoneScore;
      repelY += ny * zoneScore;
    }

    // 2. High-threat incoming enemy projectiles (lobbed bombs, railguns, waves, hooks)
    for (let i = 0; i < match.projectiles.length; i++) {
      const p = match.projectiles[i];
      if (!p.alive || p.team === bot.team) continue;
      if (p.lobbed) {
        const dTarget = Math.hypot(bot.x - p.targetX, bot.y - p.targetY);
        const blastDangerR = Math.max(p.aoeRadius, 48) + 22;
        if (dTarget < blastDangerR) {
          const s = 0.9;
          dangerScore += s;
          if (p.kind === 'cluster_bomblet' || p.kind === 'thermite_charge') {
            critical = true;
          }
          if (!worstHazardCenter) worstHazardCenter = { x: p.targetX, y: p.targetY };
          const d = Math.max(1, dTarget);
          repelX += ((bot.x - p.targetX) / d) * s;
          repelY += ((bot.y - p.targetY) / d) * s;
        }
        continue;
      }

      const pdx = bot.x - p.x;
      const pdy = bot.y - p.y;
      const dist = Math.hypot(pdx, pdy);
      if (dist > 240) continue;

      const speed = Math.hypot(p.vx, p.vy);
      if (speed < 10) continue;
      const dirX = p.vx / speed;
      const dirY = p.vy / speed;
      const forwardDot = pdx * dirX + pdy * dirY;
      if (forwardDot < 0) continue;

      const perpDist = Math.abs(pdx * -dirY + pdy * dirX);
      const threatCorridor = (p.radius || 10) + 30;
      if (perpDist < threatCorridor) {
        const s =
          p.kind === 'railgun' || p.kind === 'laser_pierce' || p.kind === 'grapple_hook'
            ? 0.85
            : 0.65;
        dangerScore += s;
        if (p.kind === 'laser_pierce' || p.kind === 'damage_bank_bolt') {
          critical = true;
        }
        const sideSign = pdx * -dirY + pdy * dirX >= 0 ? 1 : -1;
        repelX += -dirY * sideSign * s;
        repelY += dirX * sideSign * s;
        if (!worstHazardCenter) worstHazardCenter = { x: p.x, y: p.y };
      }
    }

    if (dangerScore < 0.45) {
      this.currentDanger.score = dangerScore;
      this.currentDanger.critical = false;
      this.currentDanger.escapePos = null;
      this.currentDanger.fleeCenter = null;
      return this.currentDanger;
    }

    const rMag = Math.hypot(repelX, repelY);
    const escDirX = rMag > 0.01 ? repelX / rMag : 0;
    const escDirY = rMag > 0.01 ? repelY / rMag : bot.team === 'blue' ? 1 : -1;
    const escapePos = this.findBestEscapePoint(
      bot,
      escDirX,
      escDirY,
      match.zones,
      match.grid
    );

    this.currentDanger.score = dangerScore;
    this.currentDanger.critical = critical;
    this.currentDanger.escapePos = escapePos;
    this.currentDanger.fleeCenter = worstHazardCenter;
    return this.currentDanger;
  }

  private findBestEscapePoint(
    bot: BrawlerState,
    prefX: number,
    prefY: number,
    _zones: readonly ZoneState[],
    _grid: TileType[][]
  ): Vec2 {
    const baseAngle = Math.atan2(prefY, prefX);
    const candidateAngles = [0, 0.55, -0.55, 1.1, -1.1, Math.PI * 0.5, -Math.PI * 0.5];
    const dist = 2.6 * TILE_SIZE;

    for (let i = 0; i < candidateAngles.length; i++) {
      const a = baseAngle + candidateAngles[i];
      const cx = bot.x + Math.cos(a) * dist;
      const cy = bot.y + Math.sin(a) * dist;
      if (this.pathfinder.isWalkableWorld(cx, cy, 18)) {
        return { x: cx, y: cy };
      }
    }

    return this.getSafestSpawnPos(bot);
  }

  private selectBestEnemy(match: MatchState, bot: BrawlerState): BrawlerState | null {
    let best: BrawlerState | null = null;
    let bestScore = -Infinity;
    const isTankOrFighter = !bot.isZombie && (bot.classId === 'mech' || bot.classId === 'brawler');
    const hardFocusBonus = this.profile.difficulty === 'hard' ? 1.35 : 1.0;

    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (!other.alive || other.team === bot.team) continue;
      if (!bot.isZombie && !other.visibleToEnemy) continue;

      const dist = Math.hypot(other.x - bot.x, other.y - bot.y);
      const hpRatio = other.hp / Math.max(1, other.maxHp);

      let score = 1000 - dist;
      score += (1 - hpRatio) * 340 * hardFocusBonus;

      if (other.spawnProtectTimer > 0 || other.spawnShieldTimer > 0) {
        score -= 900;
      }

      // Mode-specific priority targeting
      if (match.config.mode === 'core_grab') {
        score += other.coresHeld * 85 * hardFocusBonus;
      } else if (match.config.mode === 'bounty') {
        score += (other.bountyValue - 2) * 120 * hardFocusBonus;
      } else if (match.config.mode === 'control' && match.controlZone) {
        if (Math.hypot(other.x - match.controlZone.x, other.y - match.controlZone.y) <= match.controlZone.radius) {
          score += 220;
        }
      } else if (match.config.mode === 'horde' && !bot.isZombie) {
        if (other.zombieArchetype === 'boss') score += 260;
        else if (other.zombieArchetype === 'spitter') score += 180;
        else if (other.zombieArchetype === 'runner' && dist < 4.5 * TILE_SIZE) score += 200;

        // Hunter (Hyper-Pierce Rail) & Glitcher (Arc Cascade) gain bonus value targeting clustered zombies
        if (bot.classId === 'hunter' || bot.classId === 'glitcher') {
          let clusterCount = 0;
          for (let j = 0; j < match.brawlers.length; j++) {
            const z2 = match.brawlers[j];
            if (!z2.alive || z2.team === bot.team || z2.id === other.id) continue;
            if (Math.hypot(z2.x - other.x, z2.y - other.y) <= 3.0 * TILE_SIZE) {
              clusterCount++;
            }
          }
          score += Math.min(3, clusterCount) * 85;
        }
      }

      // Role-authentic targeting: Assassins dive Sniper/Medic/Bomber; Tanks peel for wounded allies
      if (!bot.isZombie) {
        if (
          bot.classId === 'assassin' &&
          (other.classId === 'hunter' || other.classId === 'medic' || other.classId === 'hazard')
        ) {
          score += 220;
        }
        if (isTankOrFighter) {
          // Peel bonus: if this enemy is threatening a low-HP ally (or Player in Horde), peel them!
          for (let j = 0; j < match.brawlers.length; j++) {
            const ally = match.brawlers[j];
            if (!ally.alive || ally.team !== bot.team || ally.id === bot.id) continue;
            const allyHpRatio = ally.hp / Math.max(1, ally.maxHp);
            if (allyHpRatio < 0.6 || ally.coresHeld >= 4 || ally.classId === 'medic') {
              if (Math.hypot(other.x - ally.x, other.y - ally.y) < 3.6 * TILE_SIZE) {
                score += 260;
                break;
              }
            }
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  private selectInjuredAlly(match: MatchState, bot: BrawlerState): BrawlerState | null {
    let best: BrawlerState | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (!other.alive || other.team !== bot.team || other.id === bot.id) continue;
      const hpRatio = other.hp / Math.max(1, other.maxHp);
      if (hpRatio >= 0.8) continue;

      const dist = Math.hypot(other.x - bot.x, other.y - bot.y);
      const priorityBonus =
        other.coresHeld * 45 +
        (match.config.mode === 'horde' && other.isPlayer ? 120 : 0) +
        (match.config.mode === 'bounty' ? (other.bountyValue - 2) * 35 : 0);
      const score = (1 - hpRatio) * 650 + priorityBonus - dist * 0.35;
      if (score > bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  private countInjuredAllies(match: MatchState, bot: BrawlerState): number {
    let count = 0;
    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (!other.alive || other.team !== bot.team) continue;
      if (other.hp / Math.max(1, other.maxHp) < 0.85) {
        if (Math.hypot(other.x - bot.x, other.y - bot.y) <= 4.2 * TILE_SIZE) {
          count++;
        }
      }
    }
    return count;
  }

  private countNearbyAllies(match: MatchState, bot: BrawlerState, radiusPx: number): number {
    let count = 0;
    const rSq = radiusPx * radiusPx;
    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (!other.alive || other.team !== bot.team || other.id === bot.id) continue;
      const dx = other.x - bot.x;
      const dy = other.y - bot.y;
      if (dx * dx + dy * dy <= rSq) count++;
    }
    return count;
  }

  private countEnemiesWithin(match: MatchState, bot: BrawlerState, radiusPx: number): number {
    let count = 0;
    const rSq = radiusPx * radiusPx;
    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (!other.alive || other.team === bot.team || !other.visibleToEnemy) continue;
      const dx = other.x - bot.x;
      const dy = other.y - bot.y;
      if (dx * dx + dy * dy <= rSq) count++;
    }
    return count;
  }

  private selectBestCore(match: MatchState, bot: BrawlerState): CorePickup | null {
    let best: CorePickup | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < match.cores.length; i++) {
      const core = match.cores[i];
      if (!core.active) continue;
      const dist = Math.hypot(core.x - bot.x, core.y - bot.y);
      let threatPenalty = 0;
      for (let j = 0; j < match.brawlers.length; j++) {
        const e = match.brawlers[j];
        if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
        if (Math.hypot(core.x - e.x, core.y - e.y) < 3.0 * TILE_SIZE) {
          threatPenalty += 220;
        }
      }
      const score = 1000 - dist - threatPenalty - core.pickupDelay * 120;
      if (score > bestScore) {
        bestScore = score;
        best = core;
      }
    }

    return best;
  }

  private findTopEnemyCoreCarrier(match: MatchState, bot: BrawlerState): BrawlerState | null {
    let best: BrawlerState | null = null;
    let maxCores = 0;
    for (let i = 0; i < match.brawlers.length; i++) {
      const e = match.brawlers[i];
      if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
      if (e.coresHeld > maxCores) {
        maxCores = e.coresHeld;
        best = e;
      }
    }
    return best;
  }

  private findRetreatDestination(match: MatchState, bot: BrawlerState): Vec2 {
    for (let i = 0; i < match.zones.length; i++) {
      const z = match.zones[i];
      if (z.team === bot.team && z.type === 'heal_ring') {
        if (Math.hypot(z.x - bot.x, z.y - bot.y) < 6 * TILE_SIZE) {
          return { x: z.x, y: z.y };
        }
      }
    }
    return this.getSafestSpawnPos(bot);
  }

  private getSafestSpawnPos(bot: BrawlerState): Vec2 {
    const spawns = bot.team === 'blue' ? BLUE_SPAWNS : RED_SPAWNS;
    let best = tileToWorldCenter(spawns[1].x, spawns[1].y);
    let bestScore = -Infinity;

    for (let i = 0; i < spawns.length; i++) {
      const s = spawns[i];
      const world = tileToWorldCenter(s.x, s.y);
      let nearestEnemy = 9999;
      for (let j = 0; j < this.currentMatch.brawlers.length; j++) {
        const other = this.currentMatch.brawlers[j];
        if (!other.alive || other.team === bot.team || !other.visibleToEnemy) continue;
        const d = Math.hypot(world.x - other.x, world.y - other.y);
        if (d < nearestEnemy) nearestEnemy = d;
      }
      const distSelf = Math.hypot(world.x - bot.x, world.y - bot.y);
      const score = nearestEnemy - distSelf * 0.35;
      if (score > bestScore) {
        bestScore = score;
        best = world;
      }
    }

    return best;
  }

  private findTacticalBush(match: MatchState, bot: BrawlerState): Vec2 | null {
    const botTile = worldToTile(bot.x, bot.y);
    const coreCenter = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    const isFlanker = bot.classId === 'assassin' || bot.classId === 'brawler';
    let best: Vec2 | null = null;
    let bestScore = -Infinity;

    const minR = Math.max(1, botTile.y - 6);
    const maxR = Math.min(GRID_HEIGHT - 2, botTile.y + 6);
    const minC = Math.max(1, botTile.x - 6);
    const maxC = Math.min(GRID_WIDTH - 2, botTile.x + 6);

    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (match.grid[r]?.[c] !== 3) continue;
        const pos = tileToWorldCenter(c, r);
        const distSelf = Math.hypot(pos.x - bot.x, pos.y - bot.y);
        if (distSelf > 6.5 * TILE_SIZE) continue;
        const distCore = Math.hypot(pos.x - coreCenter.x, pos.y - coreCenter.y);
        // Assassins/Brawlers slightly favor outer flank bushes to avoid sniper mid-lanes
        const flankBonus = isFlanker && (c <= 3 || c >= GRID_WIDTH - 4) ? 65 : 0;
        const score = 500 + flankBonus - distSelf * 0.5 - distCore * 0.42;
        if (score > bestScore) {
          bestScore = score;
          best = pos;
        }
      }
    }

    return best;
  }

  private getDefaultAdvanceTarget(match: MatchState, bot: BrawlerState): Vec2 {
    if (match.config.mode === 'control' && match.controlZone) {
      return this.computeControlZoneSlot(
        match,
        bot,
        match.controlZone.x,
        match.controlZone.y,
        match.controlZone.radius
      );
    }

    const coreWorld = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    const offsetY = bot.team === 'blue' ? 1.8 * TILE_SIZE : -1.8 * TILE_SIZE;
    // Flankers prefer outer lanes; tanks/snipers take mid/off-mid
    const laneHash =
      bot.classId === 'assassin'
        ? (this.botSlotHash & 1) === 0
          ? -1.8
          : 1.8
        : (this.botSlotHash % 3) - 1;

    const raw: Vec2 = {
      x: coreWorld.x + laneHash * 2.5 * TILE_SIZE,
      y: coreWorld.y + offsetY,
    };
    const tile = worldToTile(raw.x, raw.y);
    const t = match.grid[tile.y]?.[tile.x];
    if (t === 0 || t === 3 || t === 4) {
      return raw;
    }
    const safeTile = this.pathfinder.findNearestWalkableTile(tile.x, tile.y);
    return tileToWorldCenter(safeTile.x, safeTile.y);
  }

  private clampWalkableGoal(x: number, y: number, bot: BrawlerState): Vec2 {
    const clampedX = Math.max(TILE_SIZE, Math.min((GRID_WIDTH - 1) * TILE_SIZE, x));
    const clampedY = Math.max(TILE_SIZE, Math.min((GRID_HEIGHT - 1) * TILE_SIZE, y));
    if (this.pathfinder.isWalkableWorld(clampedX, clampedY, 16)) {
      return { x: clampedX, y: clampedY };
    }
    const tile = worldToTile(clampedX, clampedY);
    const safe = this.pathfinder.findNearestWalkableTile(tile.x, tile.y);
    const world = tileToWorldCenter(safe.x, safe.y);
    return Math.hypot(world.x - bot.x, world.y - bot.y) > 12 ? world : { x: bot.x, y: bot.y };
  }

  private requestBotPath(bot: BrawlerState, target: Vec2, force = false): Vec2[] {
    this.scratchBotPos.x = bot.x;
    this.scratchBotPos.y = bot.y;
    return this.pathfinder.requestPath(bot.id, this.scratchBotPos, target, force);
  }

  private hasBotLos(bot: BrawlerState, target: BrawlerState, clearancePx: number): boolean {
    this.scratchBotPos.x = bot.x;
    this.scratchBotPos.y = bot.y;
    this.scratchTargetPos.x = target.x;
    this.scratchTargetPos.y = target.y;
    return this.pathfinder.hasLineOfSight(this.scratchBotPos, this.scratchTargetPos, clearancePx);
  }

  private hasBotWallOnlyLos(bot: BrawlerState, target: BrawlerState): boolean {
    this.scratchBotPos.x = bot.x;
    this.scratchBotPos.y = bot.y;
    this.scratchTargetPos.x = target.x;
    this.scratchTargetPos.y = target.y;
    return this.pathfinder.hasWallOnlyLineOfSight(this.scratchBotPos, this.scratchTargetPos);
  }
}

export type { ProjectileState };
