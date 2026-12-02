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
  MatchState,
  ProjectileState,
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
  fireDelayMultiplier: number;
  firePauseSec: number;
}

export const DIFFICULTY_PROFILES: Record<BotDifficulty, DifficultyProfile> = {
  easy: {
    difficulty: 'easy',
    btIntervalSec: 0.16,
    reactionDelaySec: 0.36,
    aimSpreadRad: 0.16,
    aimLeadFactor: 0.25,
    dodgeChance: 0.32,
    superChance: 0.55,
    flashChance: 0.15,
    fireDelayMultiplier: 1.25,
    firePauseSec: 0.42,
  },
  normal: {
    difficulty: 'normal',
    btIntervalSec: 0.1,
    reactionDelaySec: 0.16,
    aimSpreadRad: 0.08,
    aimLeadFactor: 0.65,
    dodgeChance: 0.74,
    superChance: 0.88,
    flashChance: 0.6,
    fireDelayMultiplier: 1.05,
    firePauseSec: 0.26,
  },
  hard: {
    difficulty: 'hard',
    btIntervalSec: 0.1, // 10 Hz decision tick
    reactionDelaySec: 0.06,
    aimSpreadRad: 0.035,
    aimLeadFactor: 0.9,
    dodgeChance: 0.95,
    superChance: 1.0,
    flashChance: 0.9,
    fireDelayMultiplier: 1.0,
    firePauseSec: 0.15,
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

/**
 * Per-bot Mistreevous BehaviourTree controller running at 10 Hz (scaled by difficulty).
 * Evaluates tactical priorities (dodge > retreat > heal_ally > contest_core > bush_ambush > combat_engage)
 * and outputs steering, aim, Attack, Super, and Universal Flash decisions.
 */
export class BotBehaviorAgent {
  public readonly botId: string;
  private readonly tree: BehaviourTree;
  private readonly pathfinder: Pathfinder;
  private profile: DifficultyProfile;

  // Tick & reaction timers
  private btTimer: number;
  private reactionTimer = 0;
  private fireGateTimer = 0;
  private strafeTimer = 0;
  private strafeSign = 1;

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
    this.profile = profile;
    this.pathfinder = pathfinder;
    this.btTimer = staggerOffsetSec;
    this.strafeSign = Math.random() < 0.5 ? 1 : -1;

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
      canDodgeHazard: () => this.guardDodgeHazard(),
      dodgeHazard: () => this.actDodgeHazard(),
      canRetreat: () => this.guardRetreat(),
      retreatToSafety: () => this.actRetreat(),
      canHealAlly: () => this.guardHealAlly(),
      healInjuredAlly: () => this.actHealAlly(),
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
    this.lastKnownEnemyPos = null;
    this.lastKnownEnemyAge = 99;
    this.lastTargetId = null;
    this.reactionTimer = 0;
    this.fireGateTimer = 0;
    this.decision.aimAngle = bot.aimAngle;
    this.decision.wantAttack = false;
    this.decision.wantSuper = false;
    this.decision.wantFlash = false;
    this.decision.wantGadget = false;
    this.decision.steering.path = [];
  }

  /**
   * Advances timers at 60 Hz, steps the Mistreevous BehaviorTree at ~10 Hz,
   * and returns one-frame Attack / Super / Flash triggers + continuous steering request.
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
      }
      this.decision.intent = bot.stunTimer > 0 ? 'stunned' : 'respawning';
      this.decision.btStatus = 'IDLE';
      this.decision.steering = {
        mode: 'hold',
        path: [],
        targetPos: null,
        fleePos: null,
      };
      return this.decision;
    }

    this.btTimer -= dt;
    this.reactionTimer = Math.max(0, this.reactionTimer - dt);
    this.fireGateTimer = Math.max(0, this.fireGateTimer - dt);
    this.dodgeRollCooldown = Math.max(0, this.dodgeRollCooldown - dt);
    this.ambushCooldown = Math.max(0, this.ambushCooldown - dt);
    this.lastKnownEnemyAge += dt;
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 0.7 + Math.random() * 0.9;
      this.strafeSign = Math.random() < 0.5 ? 1 : -1;
    }

    if (this.btTimer <= 0) {
      this.btTimer = this.profile.btIntervalSec;
      this.refreshPerception(match, bot);
      this.tree.step();
      this.currentBtStatus = this.tree.getState();
      this.decision.btStatus = this.currentBtStatus;
      this.decision.activeNode = this.currentActiveNode;
      this.decision.dangerScore = this.currentDanger.score;
    } else if (this.decision.steering.targetPos) {
      // Refresh cached path reference at 60 Hz (Pathfinder internally throttles A* to 4 Hz)
      this.decision.steering.path = this.pathfinder.requestPath(
        bot.id,
        { x: bot.x, y: bot.y },
        this.decision.steering.targetPos
      );
    }

    return this.decision;
  }

  private refreshPerception(match: MatchState, bot: BrawlerState): void {
    this.currentDanger = this.assessDanger(match, bot);
    this.currentTarget = this.selectBestEnemy(match, bot);
    this.currentInjuredAlly =
      bot.classId === 'medic' ? this.selectInjuredAlly(match, bot) : null;
    this.currentCore =
      match.config.mode === 'core_grab' ? this.selectBestCore(match, bot) : null;

    if (this.currentTarget) {
      this.lastKnownEnemyPos = { x: this.currentTarget.x, y: this.currentTarget.y };
      this.lastKnownEnemyAge = 0;
      if (this.lastTargetId !== this.currentTarget.id) {
        this.lastTargetId = this.currentTarget.id;
        this.reactionTimer = this.profile.reactionDelaySec;
      }
    } else {
      this.lastTargetId = null;
    }

    if (this.currentDanger.score >= 0.45) {
      if (this.dodgeRollCooldown <= 0) {
        this.dodgeCommitted = Math.random() < this.profile.dodgeChance;
        this.dodgeRollCooldown = 0.45;
      }
    } else {
      this.dodgeCommitted = false;
    }
  }

  // ==================== BT Guards ====================

  private guardDodgeHazard(): boolean {
    return this.currentDanger.score >= 0.45 && this.dodgeCommitted && this.currentDanger.escapePos !== null;
  }

  private guardRetreat(): boolean {
    const bot = this.currentBot;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    const enemyNear =
      this.currentTarget !== null &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 6.5 * TILE_SIZE;

    if (this.isRetreating) {
      // Hysteresis: recover above 46% HP (or 55% if still under pressure)
      const recoverThreshold = enemyNear ? 0.55 : 0.44;
      if (hpRatio >= recoverThreshold) {
        this.isRetreating = false;
      }
    } else {
      const lowHp = hpRatio < 0.3;
      const highCoreCaution =
        this.currentMatch.config.mode === 'core_grab' &&
        bot.coresHeld >= 5 &&
        hpRatio < 0.45 &&
        enemyNear;
      if (lowHp || highCoreCaution) {
        this.isRetreating = true;
      }
    }

    return this.isRetreating;
  }

  private guardHealAlly(): boolean {
    if (this.currentBot.classId !== 'medic') return false;
    return this.currentInjuredAlly !== null;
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

    // Contest central spawner shortly before next core appears if not mid-duel
    const closeEnemy =
      this.currentTarget !== null &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 3.6 * TILE_SIZE;
    return this.currentMatch.coreSpawnTimer <= 2.5 && !closeEnemy;
  }

  private guardBushAmbush(): boolean {
    const bot = this.currentBot;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
    if (hpRatio < 0.4 || bot.revealedTimer && bot.revealedTimer > 0) {
      this.ambushBushPos = null;
      return false;
    }
    if (bot.coresHeld >= 6 || this.ambushCooldown > 0) {
      this.ambushBushPos = null;
      return false;
    }

    // Assassins, Brawlers, Jesters, and Glitchers excel at bush ambushes
    const ambushClass =
      bot.classId === 'assassin' ||
      bot.classId === 'brawler' ||
      bot.classId === 'jester' ||
      bot.classId === 'glitcher' ||
      bot.classId === 'mech';
    if (!ambushClass) return false;

    // Don't bush-camp if already dueling someone within combat range outside a bush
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
      if (this.ambushTimer > 4.2) {
        this.ambushBushPos = null;
        this.ambushTimer = 0;
        this.ambushCooldown = 8.0;
        return false;
      }
      return true;
    }

    const bush = this.findTacticalBush(this.currentMatch, bot);
    if (bush) {
      this.ambushBushPos = bush;
      this.ambushTimer = 0;
      return true;
    }
    return false;
  }

  // ==================== BT Actions ====================

  private actDodgeHazard(): State {
    const bot = this.currentBot;
    const escapePos = this.currentDanger.escapePos ?? this.getSafestSpawnPos(bot);
    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, escapePos, true);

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
      bot.hp / Math.max(1, bot.maxHp) < 0.72 &&
      Math.random() < this.profile.flashChance
    ) {
      this.decision.aimAngle = Math.atan2(escapePos.y - bot.y, escapePos.x - bot.x);
      this.decision.wantFlash = true;
    } else if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, false);
    }

    return State.SUCCEEDED;
  }

  private actRetreat(): State {
    const bot = this.currentBot;
    const safePos = this.findRetreatDestination(this.currentMatch, bot);
    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, safePos);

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

    // Defensive Super when low HP and threatened
    const nearestDist = this.currentTarget
      ? Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y)
      : Infinity;
    const hpRatio = bot.hp / Math.max(1, bot.maxHp);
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
    }

    // Defensive Flash away from close pursuer
    if (
      nearestDist < 175 &&
      bot.flashCooldown <= 0 &&
      bot.hp / Math.max(1, bot.maxHp) < 0.28 &&
      Math.random() < this.profile.flashChance
    ) {
      this.decision.aimAngle = Math.atan2(safePos.y - bot.y, safePos.x - bot.x);
      this.decision.wantFlash = true;
      return State.SUCCEEDED;
    }

    // Kite backward if enemy is chasing within range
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
    const hasLos = this.pathfinder.hasLineOfSight(
      { x: bot.x, y: bot.y },
      { x: ally.x, y: ally.y },
      6
    );

    // Move to ~3.8 tiles from injured ally, avoiding close enemies
    let movePos: Vec2 = { x: ally.x, y: ally.y };
    if (dist < 4.5 * TILE_SIZE && hasLos) {
      const ang = Math.atan2(bot.y - ally.y, bot.x - ally.x);
      const desiredPos = {
        x: ally.x + Math.cos(ang) * 3.5 * TILE_SIZE,
        y: ally.y + Math.sin(ang) * 3.5 * TILE_SIZE,
      };
      if (this.pathfinder.isWalkableWorld(desiredPos.x, desiredPos.y, 18)) {
        movePos = desiredPos;
      }
    }

    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, movePos);
    const closeEnemy =
      this.currentTarget &&
      Math.hypot(this.currentTarget.x - bot.x, this.currentTarget.y - bot.y) < 3.0 * TILE_SIZE
        ? { x: this.currentTarget.x, y: this.currentTarget.y }
        : null;

    this.decision.steering = {
      mode: dist <= 4.0 * TILE_SIZE && hasLos ? 'arrive' : 'seek',
      path,
      targetPos: movePos,
      fleePos: closeEnemy,
      arriveTolerance: 24,
    };
    this.decision.targetPos = { x: ally.x, y: ally.y };
    this.decision.targetId = ally.id;
    this.decision.intent = 'heal_ally';
    this.currentActiveNode = 'heal_ally';

    // Heal Drone Super if ally is seriously hurt or multiple allies hurt
    if (
      bot.superCharge >= 1 &&
      dist <= 4.5 * TILE_SIZE &&
      (ally.hp / Math.max(1, ally.maxHp) < 0.55 || this.countInjuredAllies(this.currentMatch, bot) >= 2) &&
      Math.random() < this.profile.superChance
    ) {
      this.decision.aimAngle = Math.atan2(ally.y - bot.y, ally.x - bot.x);
      this.decision.wantSuper = true;
    }

    // Fire Bio-Pulse Bolt into ally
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
        Math.max(classDef.attackCooldownSec, classDef.attackCooldownSec * this.profile.fireDelayMultiplier) +
        this.profile.firePauseSec;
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

    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, goalPos);
    const dist = Math.hypot(goalPos.x - bot.x, goalPos.y - bot.y);

    this.decision.steering = {
      mode: this.currentCore ? 'seek' : 'arrive',
      path,
      targetPos: goalPos,
      fleePos: null,
      strafeSign: dist < 4.5 * TILE_SIZE ? this.strafeSign : 0,
      strafeWeight: dist < 4.5 * TILE_SIZE ? 0.25 : 0,
    };
    this.decision.targetPos = goalPos;
    this.decision.targetId = this.currentTarget?.id ?? null;
    this.decision.intent = this.currentCore ? 'collect_core' : 'contest_core';
    this.currentActiveNode = 'contest_core';

    // Shoot visible enemies while contesting/collecting cores
    if (this.currentTarget) {
      this.tryFireAtTarget(bot, this.currentTarget, true);
    } else {
      this.decision.aimAngle = Math.atan2(goalPos.y - bot.y, goalPos.x - bot.x);
    }

    return State.SUCCEEDED;
  }

  private actBushAmbush(): State {
    const bot = this.currentBot;
    const bushPos = this.ambushBushPos;
    if (!bushPos) return State.FAILED;

    const classDef = getClassDef(bot.classId);
    const target = this.currentTarget;

    // Check if an enemy walked into lethal ambush distance
    if (target) {
      const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
      const triggerRangePx =
        classDef.rangeTiles <= 3.5
          ? classDef.rangeTiles * TILE_SIZE * 1.15
          : Math.min(classDef.rangeTiles, 6.5) * TILE_SIZE;

      if (bot.inBush && dist <= triggerRangePx) {
        // Spring the ambush!
        this.ambushBushPos = null;
        this.ambushCooldown = 8.0;
        this.engageTarget(bot, target, 'bush_ambush_strike');
        this.currentActiveNode = 'bush_ambush';
        return State.SUCCEEDED;
      }
    }

    const distToBush = Math.hypot(bushPos.x - bot.x, bushPos.y - bot.y);
    const path =
      distToBush > 20
        ? this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, bushPos)
        : [];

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

    // No visible enemy: advance toward last seen position or center arena
    const patrolGoal =
      this.lastKnownEnemyPos && this.lastKnownEnemyAge < 3.5
        ? this.lastKnownEnemyPos
        : this.getDefaultAdvanceTarget(this.currentMatch, bot);

    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, patrolGoal);
    this.decision.steering = {
      mode: 'arrive',
      path,
      targetPos: patrolGoal,
      fleePos: null,
      arriveTolerance: 28,
    };
    this.decision.targetPos = patrolGoal;
    this.decision.targetId = null;
    this.decision.intent = 'patrol_advance';
    this.decision.aimAngle = Math.atan2(patrolGoal.y - bot.y, patrolGoal.x - bot.x);

    return State.SUCCEEDED;
  }

  // ==================== Combat & Positioning ====================

  private engageTarget(bot: BrawlerState, target: BrawlerState, intentLabel: string): void {
    const classDef = getClassDef(bot.classId);
    const maxRangePx = classDef.rangeTiles * TILE_SIZE;
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;
    const dist = Math.hypot(dx, dy);
    const hasLos =
      classDef.aimType === 'lob' ||
      this.pathfinder.hasLineOfSight({ x: bot.x, y: bot.y }, { x: target.x, y: target.y }, 4);

    // Determine optimal engagement range per class archetype
    let minPreferredPx: number;
    let maxPreferredPx: number;
    let strafeWeight = 0.35;

    switch (bot.classId) {
      case 'brawler':
      case 'mech':
      case 'assassin':
        minPreferredPx = 0;
        maxPreferredPx = maxRangePx * 0.78;
        strafeWeight = 0.22;
        break;
      case 'hunter':
        minPreferredPx = 5.2 * TILE_SIZE;
        maxPreferredPx = Math.min(classDef.rangeTiles, 9.5) * TILE_SIZE * 0.92;
        strafeWeight = 0.45;
        break;
      case 'hazard':
        minPreferredPx = 3.6 * TILE_SIZE;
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
          // 'gun' mode
          minPreferredPx = 4.2 * TILE_SIZE;
          maxPreferredPx = 6.2 * TILE_SIZE;
          strafeWeight = 0.42;
        }
        break;
      default:
        // medic, glitcher
        minPreferredPx = 3.5 * TILE_SIZE;
        maxPreferredPx = maxRangePx * 0.85;
        strafeWeight = 0.4;
        break;
    }

    let moveGoal: Vec2 = { x: target.x, y: target.y };
    let fleePos: Vec2 | null = null;
    let mode: 'seek' | 'arrive' | 'flee' = 'seek';

    if (dist < minPreferredPx && hasLos) {
      // Kite away while maintaining firing distance
      mode = 'flee';
      fleePos = { x: target.x, y: target.y };
      const awayAngle = Math.atan2(bot.y - target.y, bot.x - target.x);
      moveGoal = this.clampWalkableGoal(
        bot.x + Math.cos(awayAngle) * 3.0 * TILE_SIZE,
        bot.y + Math.sin(awayAngle) * 3.0 * TILE_SIZE,
        bot
      );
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
      // Advance into range or around blocking wall for clear LOS
      mode = 'seek';
      moveGoal = { x: target.x, y: target.y };
    }

    const path = this.pathfinder.requestPath(bot.id, { x: bot.x, y: bot.y }, moveGoal);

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

    // Offensive Flash gap-close for melee/assassin onto low-HP or ranged enemies
    if (
      (bot.classId === 'brawler' || bot.classId === 'mech' || bot.classId === 'assassin') &&
      bot.flashCooldown <= 0 &&
      dist > 2.4 * TILE_SIZE &&
      dist <= 4.3 * TILE_SIZE &&
      (target.hp < 2200 || target.classId === 'hunter' || target.classId === 'hazard') &&
      bot.hp / Math.max(1, bot.maxHp) > 0.45 &&
      Math.random() < this.profile.flashChance * 0.75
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
    const hasLos =
      isLobber ||
      this.pathfinder.hasLineOfSight({ x: bot.x, y: bot.y }, { x: target.x, y: target.y }, 4);

    // Avoid wasting ammo/Supers into a 5s spawn-protected enemy
    const targetProtected = target.spawnProtectTimer > 0;

    // Evaluate gadget usage (each class has its own logic + trigger rules)
    if (this.shouldUseGadget(bot, target, dist, targetProtected)) {
      this.decision.aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);
      this.decision.wantGadget = true;
      return;
    }

    // Evaluate Super trigger (Hunter Laser Pierce capped at 10.5 tiles)
    const superCapPx = bot.classId === 'hunter' ? 10.5 * TILE_SIZE : maxRangePx * 1.3;
    if (
      allowOffensiveSuper &&
      !targetProtected &&
      bot.superCharge >= 1 &&
      dist <= superCapPx &&
      Math.random() < this.profile.superChance
    ) {
      const shouldSuper = this.shouldCastOffensiveSuper(bot, target, dist);
      if (shouldSuper) {
        this.decision.aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);
        this.decision.wantSuper = true;
        return;
      }
    }

    // Determine effective primary attack range
    let effectiveRange: number;
    if (bot.classId === 'hunter') {
      effectiveRange = maxRangePx; // Strictly <= 9.5 tiles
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
      effectiveRange = maxRangePx * 0.95;
    } else {
      effectiveRange = maxRangePx * 1.0;
    }

    // Strict range cap: never lock aim onto Sniper targets beyond 9.5 tiles (nor fire beyond effectiveRange)
    if (dist > effectiveRange) {
      return;
    }

    this.decision.aimAngle = this.computeAimAngle(bot, target, classDef.projectileSpeed);

    // Don't dump all ammo into spawn-protected foes unless holding full ammo at close range
    if (targetProtected && (dist > 2.5 * TILE_SIZE || bot.ammo < bot.maxAmmo - 0.25)) {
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
        Math.max(classDef.attackCooldownSec, classDef.attackCooldownSec * this.profile.fireDelayMultiplier) +
        this.profile.firePauseSec;
    }
  }

  /**
   * Decides whether a bot should fire its gadget right now.
   * Each gadget has its own sensible trigger, so bots use their gadget
   * roughly as often as a decent human would.
   */
  private shouldUseGadget(
    bot: BrawlerState,
    target: BrawlerState | null,
    dist: number,
    targetProtected: boolean
  ): boolean {
    const g = bot.gadget;
    if (g.cooldown > 0) return false;
    if (!bot.alive || bot.stunTimer > 0) return false;

    // Damage Bank needs a second press to release; bots release when hurt.
    if (bot.gadgetId === 'mech_damagebank') {
      if (g.active) {
        return g.charge > 200 && target !== null && !targetProtected;
      }
      return bot.hp < bot.maxHp * 0.85 && dist < 6.0 * TILE_SIZE;
    }

    // Random gate so bots do not fire the instant the cooldown ends.
    if (Math.random() > 0.35) return false;

    switch (bot.gadgetId) {
      case 'brawler_grapple':
        return (
          target !== null &&
          !targetProtected &&
          dist > 2.0 * TILE_SIZE &&
          dist < 7.0 * TILE_SIZE
        );
      case 'brawler_wavebreak':
        return target !== null && !targetProtected && dist > 3.0 * TILE_SIZE;
      case 'brawler_adrenaline':
        return dist < 4.0 * TILE_SIZE && bot.hp < bot.maxHp * 0.8;

      case 'mech_bulwark':
        return bot.hp < bot.maxHp * 0.75 && dist < 5.0 * TILE_SIZE;
      case 'mech_taunt':
        return (
          target !== null &&
          !targetProtected &&
          dist < 4.5 * TILE_SIZE &&
          dist > 1.5 * TILE_SIZE
        );

      case 'medic_globalheal':
        return this.countInjuredAllies(this.currentMatch, bot) >= 1;
      case 'medic_redgun':
        return target !== null && !targetProtected;
      case 'medic_nanobarrier':
        return this.countInjuredAllies(this.currentMatch, bot) >= 1;

      case 'assassin_dashfrenzy':
        return target !== null && !targetProtected && dist < 6.0 * TILE_SIZE;
      case 'assassin_poisonfrenzy':
        return target !== null && !targetProtected && dist < 5.0 * TILE_SIZE;
      case 'assassin_toxicflask':
        return target !== null && !targetProtected && dist > 3.0 * TILE_SIZE;

      case 'hunter_mines':
        return g.charges > 0 && g.chargeRegen === 0;
      case 'hunter_scope':
        return target !== null && !targetProtected;
      case 'hunter_spotter':
        return target !== null && !targetProtected && dist > 4.0 * TILE_SIZE;

      case 'hazard_concussion':
        return target !== null && !targetProtected && dist < 3.0 * TILE_SIZE;
      case 'hazard_burnmode':
        return target !== null && !targetProtected && dist < 4.0 * TILE_SIZE;
      case 'hazard_thermite':
        return target !== null && !targetProtected && dist > 2.5 * TILE_SIZE;

      case 'jester_luckydraw':
        return true;
      case 'jester_mirrorshot':
        return target !== null && !targetProtected;
      case 'jester_twinchaos':
        return target !== null && !targetProtected;

      case 'glitcher_systemcrash':
        return target !== null && !targetProtected && dist < 6.0 * TILE_SIZE;
      case 'glitcher_datawipe':
        return target !== null && !targetProtected && dist < 7.0 * TILE_SIZE;
      case 'glitcher_firewall':
        return target !== null && !targetProtected && dist < 6.0 * TILE_SIZE;

      default:
        return false;
    }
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
        return dist <= 3.8 * TILE_SIZE;
      case 'assassin':
        // Shadow Smoke Nova drops smoke + fires 8 piercing venom shurikens (no dash LOS needed)
        return dist <= 4.2 * TILE_SIZE;
      case 'hunter':
        // Laser Pierce goes through walls, strictly capped at 10.5 tiles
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

  private computeAimAngle(
    bot: BrawlerState,
    target: BrawlerState,
    projectileSpeed?: number
  ): number {
    let aimX = target.x;
    let aimY = target.y;

    if (projectileSpeed && projectileSpeed > 0) {
      const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
      const flightTime = Math.min(0.8, dist / projectileSpeed);
      aimX += target.vx * flightTime * this.profile.aimLeadFactor;
      aimY += target.vy * flightTime * this.profile.aimLeadFactor;
    }

    const baseAngle = Math.atan2(aimY - bot.y, aimX - bot.x);
    const spread = (Math.random() * 2 - 1) * this.profile.aimSpreadRad;
    return baseAngle + spread;
  }

  // ==================== Spatial / Tactical Queries ====================

  private assessDanger(match: MatchState, bot: BrawlerState): DangerAssessment {
    let dangerScore = 0;
    let critical = false;
    let repelX = 0;
    let repelY = 0;
    let worstHazardCenter: Vec2 | null = null;
    let worstScore = 0;

    // 1. Telegraphed Supers & Persistent AOE Hazard Zones
    for (const z of match.zones) {
      if (z.team === bot.team) continue; // Friendly zones (e.g., heal_ring) are safe
      const margin =
        z.type === 'gravity_well' ? 30 : z.type === 'cluster_telegraph' ? 28 : 22;
      const dangerRadius = z.radius + margin;
      const dx = bot.x - z.x;
      const dy = bot.y - z.y;
      const dist = Math.hypot(dx, dy);
      if (dist > dangerRadius) continue;

      let weight = 0.7;
      let isCriticalZone = false;
      if (z.type === 'cluster_telegraph') {
        weight = 1.1;
        isCriticalZone = true;
      } else if (z.type === 'gravity_well') {
        weight = 1.0;
        isCriticalZone = true;
      } else if (z.type === 'shock_mine') {
        weight = 0.85;
      } else if (z.type === 'whirlwind') {
        weight = 0.9;
        isCriticalZone = dist < z.radius * 0.85;
      } else if (z.type === 'cyber_box') {
        if (z.jesterOutcome === 'smoke_invis' || z.jesterOutcome === 'speed_heal') continue;
        weight = 0.8;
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

    // 2. High-threat incoming enemy projectiles (lobbed bombs, railguns, shock mines)
    for (const p of match.projectiles) {
      if (!p.alive || p.team === bot.team) continue;
      if (p.lobbed) {
        const dTarget = Math.hypot(bot.x - p.targetX, bot.y - p.targetY);
        const blastDangerR = Math.max(p.aoeRadius, 48) + 22;
        if (dTarget < blastDangerR) {
          const s = 0.85;
          dangerScore += s;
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
      if (dist > 230) continue;

      const speed = Math.hypot(p.vx, p.vy);
      if (speed < 10) continue;
      const dirX = p.vx / speed;
      const dirY = p.vy / speed;
      const forwardDot = pdx * dirX + pdy * dirY;
      if (forwardDot < 0) continue; // Moving away

      const perpDist = Math.abs(pdx * -dirY + pdy * dirX);
      const threatCorridor = (p.radius || 10) + 30;
      if (perpDist < threatCorridor) {
        const s = 0.65;
        dangerScore += s;
        // Sidestep perpendicular to projectile velocity
        const sideSign = pdx * -dirY + pdy * dirX >= 0 ? 1 : -1;
        repelX += -dirY * sideSign * s;
        repelY += dirX * sideSign * s;
        if (!worstHazardCenter) worstHazardCenter = { x: p.x, y: p.y };
      }
    }

    if (dangerScore < 0.45) {
      return { score: dangerScore, critical: false, escapePos: null, fleeCenter: null };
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

    return {
      score: dangerScore,
      critical,
      escapePos,
      fleeCenter: worstHazardCenter,
    };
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

    for (const offset of candidateAngles) {
      const a = baseAngle + offset;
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

    for (const other of match.brawlers) {
      if (!other.alive || other.team === bot.team || !other.visibleToEnemy) continue;
      const dist = Math.hypot(other.x - bot.x, other.y - bot.y);
      const hpRatio = other.hp / Math.max(1, other.maxHp);

      let score = 1000 - dist;
      score += (1 - hpRatio) * 320;
      if (other.spawnProtectTimer > 0) {
        score -= 900;
      }
      if (match.config.mode === 'core_grab') {
        score += other.coresHeld * 75;
      }
      if (bot.classId === 'assassin' && (other.classId === 'hunter' || other.classId === 'medic')) {
        score += 180;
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

    for (const other of match.brawlers) {
      if (!other.alive || other.team !== bot.team || other.id === bot.id) continue;
      const hpRatio = other.hp / Math.max(1, other.maxHp);
      if (hpRatio >= 0.78) continue;

      const dist = Math.hypot(other.x - bot.x, other.y - bot.y);
      const score = (1 - hpRatio) * 600 + other.coresHeld * 40 - dist * 0.35;
      if (score > bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  private countInjuredAllies(match: MatchState, bot: BrawlerState): number {
    let count = 0;
    for (const other of match.brawlers) {
      if (!other.alive || other.team !== bot.team) continue;
      if (other.hp / Math.max(1, other.maxHp) < 0.85) {
        if (Math.hypot(other.x - bot.x, other.y - bot.y) <= 4.0 * TILE_SIZE) {
          count++;
        }
      }
    }
    return count;
  }

  private selectBestCore(match: MatchState, bot: BrawlerState): CorePickup | null {
    let best: CorePickup | null = null;
    let bestScore = -Infinity;

    for (const core of match.cores) {
      if (!core.active) continue;
      const dist = Math.hypot(core.x - bot.x, core.y - bot.y);
      let threatPenalty = 0;
      for (const e of match.brawlers) {
        if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
        const ed = Math.hypot(core.x - e.x, core.y - e.y);
        if (ed < 3.0 * TILE_SIZE) {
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
    for (const e of match.brawlers) {
      if (!e.alive || e.team === bot.team || !e.visibleToEnemy) continue;
      if (e.coresHeld > maxCores) {
        maxCores = e.coresHeld;
        best = e;
      }
    }
    return best;
  }

  private findRetreatDestination(match: MatchState, bot: BrawlerState): Vec2 {
    // Check if a friendly Medic heal ring is nearby and safe
    for (const z of match.zones) {
      if (z.team === bot.team && z.type === 'heal_ring') {
        const d = Math.hypot(z.x - bot.x, z.y - bot.y);
        if (d < 6 * TILE_SIZE) {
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

    for (const s of spawns) {
      const world = tileToWorldCenter(s.x, s.y);
      let nearestEnemy = 9999;
      for (const other of this.currentMatch.brawlers) {
        if (!other.alive || other.team === bot.team || !other.visibleToEnemy) continue;
        nearestEnemy = Math.min(nearestEnemy, Math.hypot(world.x - other.x, world.y - other.y));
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
        const distCore = Math.hypot(pos.x - coreCenter.x, pos.y - coreCenter.y);
        // Prefer bushes within 6 tiles that are closer to the mid-arena action
        if (distSelf > 6.5 * TILE_SIZE) continue;
        const score = 500 - distSelf * 0.5 - distCore * 0.45;
        if (score > bestScore) {
          bestScore = score;
          best = pos;
        }
      }
    }

    return best;
  }

  private getDefaultAdvanceTarget(match: MatchState, bot: BrawlerState): Vec2 {
    const coreWorld = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    // Offset slightly per class/team so bots fan out cleanly around center
    const offsetY = bot.team === 'blue' ? 1.8 * TILE_SIZE : -1.8 * TILE_SIZE;
    const laneHash = (bot.id.charCodeAt(bot.id.length - 1) % 3) - 1; // -1, 0, 1
    const raw: Vec2 = {
      x: coreWorld.x + laneHash * 2.5 * TILE_SIZE,
      y: coreWorld.y + offsetY,
    };
    const tile = worldToTile(raw.x, raw.y);
    if (match.grid[tile.y]?.[tile.x] === 0 || match.grid[tile.y]?.[tile.x] === 3 || match.grid[tile.y]?.[tile.x] === 4) {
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
}

export type { ProjectileState };
