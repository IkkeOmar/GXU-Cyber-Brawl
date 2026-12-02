import { CLASS_ORDER } from '../data/classes';
import type {
  BotDebugInfo,
  BotDifficulty,
  BrawlerState,
  ClassId,
  ISimulationEngine,
  InputState,
  MatchConfig,
  MatchState,
  TileType,
} from '../types';
import {
  BotBehaviorAgent,
  DIFFICULTY_PROFILES,
  type DifficultyProfile,
} from './BehaviorTree';
import { Pathfinder } from './Pathfinder';
import { SteeringSystem } from './Steering';

export { DIFFICULTY_PROFILES, type DifficultyProfile };
export type { BotDecision } from './BehaviorTree';
export { Pathfinder } from './Pathfinder';
export { SteeringSystem, type SteeringMode, type SteeringRequest } from './Steering';

export interface BotTeamComps {
  blueBots: ClassId[];
  redBots: ClassId[];
}

const FRONTLINE_BUCKET: readonly ClassId[] = ['mech', 'brawler', 'assassin'];
const SUPPORT_BUCKET: readonly ClassId[] = ['medic', 'glitcher', 'jester'];
const DAMAGE_BUCKET: readonly ClassId[] = ['hunter', 'hazard', 'jester'];

function pickRandomFrom<T>(items: readonly T[], exclude: Set<T>): T | null {
  const candidates = items.filter((item) => !exclude.has(item));
  if (candidates.length === 0) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function getBucketIndex(classId: ClassId): number {
  if (FRONTLINE_BUCKET.includes(classId)) return 0;
  if (SUPPORT_BUCKET.includes(classId)) return 1;
  return 2;
}

/**
 * Generates Blue (allied bots alongside player) and Red (enemy bots) class lineups
 * according to `config.botComp` ('balanced' vs 'random') and `config.teamSize` (1..3).
 */
export function buildBotTeamComps(config: MatchConfig): BotTeamComps {
  const { teamSize, botComp, playerClassId } = config;
  const blueBots: ClassId[] = [];
  const redBots: ClassId[] = [];

  if (botComp === 'balanced') {
    const buckets: readonly (readonly ClassId[])[] = [
      FRONTLINE_BUCKET,
      DAMAGE_BUCKET,
      SUPPORT_BUCKET,
    ];

    // Blue team: complement the player's chosen role without duplicating their class
    const blueUsed = new Set<ClassId>([playerClassId]);
    const playerBucket = getBucketIndex(playerClassId);
    const neededBuckets = [0, 1, 2].filter((idx) => idx !== playerBucket);

    for (let i = 0; i < teamSize - 1; i++) {
      const bucket = buckets[neededBuckets[i % neededBuckets.length]];
      const picked =
        pickRandomFrom(bucket, blueUsed) ??
        pickRandomFrom(CLASS_ORDER, blueUsed) ??
        CLASS_ORDER[i % CLASS_ORDER.length];
      blueUsed.add(picked);
      blueBots.push(picked);
    }

    // Red team: balanced Frontline + Damage/Sniper + Support/Disruptor
    const redUsed = new Set<ClassId>();
    const redOrder =
      teamSize === 1
        ? [FRONTLINE_BUCKET]
        : teamSize === 2
          ? [FRONTLINE_BUCKET, DAMAGE_BUCKET]
          : [FRONTLINE_BUCKET, SUPPORT_BUCKET, DAMAGE_BUCKET];

    for (let i = 0; i < teamSize; i++) {
      const bucket = redOrder[i % redOrder.length];
      const picked =
        pickRandomFrom(bucket, redUsed) ??
        pickRandomFrom(CLASS_ORDER, redUsed) ??
        CLASS_ORDER[i % CLASS_ORDER.length];
      redUsed.add(picked);
      redBots.push(picked);
    }
  } else {
    // Random varied compositions without duplicate classes on the same team
    const blueUsed = new Set<ClassId>([playerClassId]);
    for (let i = 0; i < teamSize - 1; i++) {
      const picked =
        pickRandomFrom(CLASS_ORDER, blueUsed) ?? CLASS_ORDER[i % CLASS_ORDER.length];
      blueUsed.add(picked);
      blueBots.push(picked);
    }

    const redUsed = new Set<ClassId>();
    for (let i = 0; i < teamSize; i++) {
      const picked =
        pickRandomFrom(CLASS_ORDER, redUsed) ?? CLASS_ORDER[i % CLASS_ORDER.length];
      redUsed.add(picked);
      redBots.push(picked);
    }
  }

  return { blueBots, redBots };
}

export function getDifficultyProfile(difficulty: BotDifficulty): DifficultyProfile {
  return DIFFICULTY_PROFILES[difficulty];
}

function createIdleInput(aimAngle = -Math.PI * 0.5): InputState {
  return {
    moveX: 0,
    moveY: 0,
    aimX: Math.cos(aimAngle),
    aimY: Math.sin(aimAngle),
    aimAngle,
    isAiming: false,
    attackPressed: false,
    attackJustPressed: false,
    superPressed: false,
    superJustPressed: false,
    flashJustPressed: false,
    gadgetJustPressed: false,
    autoAim: false,
  };
}

/**
 * Orchestrates the 3-layer Bot AI pipeline (EasyStar A* @ 4 Hz staggered,
 * Mistreevous BehaviorTree @ 10 Hz, Yuka Steering @ 60 Hz) and updates
 * `brawler.aiDebug` for the F3 debug overlay.
 */
export class BotManager {
  private readonly pathfinder: Pathfinder;
  private readonly steering: SteeringSystem;
  private readonly agents = new Map<string, BotBehaviorAgent>();
  private readonly inputs = new Map<string, InputState>();
  private activeDifficulty: BotDifficulty = 'normal';
  private gridInitialized = false;

  constructor(iterationsPerCalculation = 90) {
    this.pathfinder = new Pathfinder(iterationsPerCalculation);
    this.steering = new SteeringSystem();
  }

  public getPathfinder(): Pathfinder {
    return this.pathfinder;
  }

  public getBotInput(botId: string): InputState | undefined {
    return this.inputs.get(botId);
  }

  public getInputs(): Map<string, InputState> {
    return this.inputs;
  }

  /**
   * Resets all AI state for a fresh match.
   */
  public reset(simOrState?: ISimulationEngine | MatchState): void {
    this.pathfinder.reset();
    this.steering.reset();
    this.agents.clear();
    this.inputs.clear();
    this.gridInitialized = false;

    if (simOrState) {
      const state = this.unwrapState(simOrState);
      this.activeDifficulty = state.config.difficulty;
      this.pathfinder.setGrid(state.grid);
      this.gridInitialized = true;
      this.ensureBotsRegistered(state);
    }
  }

  /**
   * Explicitly syncs grid updates (e.g., when crates are destroyed).
   */
  public syncGrid(grid: TileType[][]): boolean {
    if (!this.gridInitialized) {
      this.pathfinder.setGrid(grid);
      this.gridInitialized = true;
      return true;
    }
    return this.pathfinder.syncGrid(grid);
  }

  public notifyCrateDestroyed(col: number, row: number): void {
    this.pathfinder.notifyTileChanged(col, row, 0);
  }

  public notifyCrateRestored(col: number, row: number): void {
    this.pathfinder.notifyTileChanged(col, row, 2);
  }

  /**
   * Advances the AI pipeline for one simulation tick (`dt` = 1/60s) and returns
   * a map of `botId -> InputState` while populating `brawler.aiDebug`.
   */
  public update(simOrState: ISimulationEngine | MatchState, dt: number): Map<string, InputState> {
    const state = this.unwrapState(simOrState);

    if (this.activeDifficulty !== state.config.difficulty) {
      this.activeDifficulty = state.config.difficulty;
      const profile = getDifficultyProfile(this.activeDifficulty);
      for (const agent of this.agents.values()) {
        agent.setProfile(profile);
      }
    }

    this.syncGrid(state.grid);
    this.ensureBotsRegistered(state);
    this.steering.syncEntities(state.brawlers);

    if (state.phase !== 'playing') {
      for (const brawler of state.brawlers) {
        if (brawler.isPlayer) continue;
        const idle = createIdleInput(brawler.aimAngle);
        this.inputs.set(brawler.id, idle);
        brawler.aiDebug = this.buildDebugInfo(brawler, state.phase.toUpperCase(), 'wait', state.phase, null, null, [], 0);
      }
      return this.inputs;
    }

    // Advance staggered 4 Hz EasyStar path calculations
    this.pathfinder.tick(dt);

    for (const brawler of state.brawlers) {
      if (brawler.isPlayer) continue;

      const agent = this.agents.get(brawler.id);
      if (!agent) continue;

      const decision = agent.update(state, brawler, dt);

      let moveX = 0;
      let moveY = 0;
      if (brawler.alive && brawler.stunTimer <= 0) {
        const move = this.steering.computeMove(
          brawler,
          state.brawlers,
          state.grid,
          decision.steering,
          dt
        );
        moveX = move.x;
        moveY = move.y;

        if (this.steering.consumeNeedsRepath(brawler.id) && decision.steering.targetPos) {
          decision.steering.path = this.pathfinder.requestPath(
            brawler.id,
            { x: brawler.x, y: brawler.y },
            decision.steering.targetPos,
            true
          );
        }
      }

      const input: InputState = {
        moveX,
        moveY,
        aimX: Math.cos(decision.aimAngle),
        aimY: Math.sin(decision.aimAngle),
        aimAngle: decision.aimAngle,
        isAiming: decision.wantAttack || decision.wantSuper || decision.wantFlash,
        attackPressed: decision.wantAttack,
        attackJustPressed: decision.wantAttack,
        superPressed: decision.wantSuper,
        superJustPressed: decision.wantSuper,
        flashJustPressed: decision.wantFlash,
        gadgetJustPressed: decision.wantGadget,
        autoAim: false,
      };
      this.inputs.set(brawler.id, input);

      brawler.aiDebug = this.buildDebugInfo(
        brawler,
        decision.btStatus,
        decision.activeNode,
        decision.intent,
        decision.targetId,
        decision.targetPos,
        decision.steering.path,
        decision.dangerScore
      );
    }

    return this.inputs;
  }

  private unwrapState(simOrState: ISimulationEngine | MatchState): MatchState {
    return 'state' in simOrState ? simOrState.state : simOrState;
  }

  private ensureBotsRegistered(state: MatchState): void {
    const bots = state.brawlers.filter((b) => !b.isPlayer);
    const totalBots = Math.max(1, bots.length);
    const profile = getDifficultyProfile(state.config.difficulty);

    // Prune bots that are no longer in state.brawlers
    const activeBotIds = new Set(bots.map((b) => b.id));
    for (const existingId of this.agents.keys()) {
      if (!activeBotIds.has(existingId)) {
        this.agents.delete(existingId);
        this.inputs.delete(existingId);
        this.pathfinder.clearBot(existingId);
      }
    }

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      if (!this.agents.has(bot.id)) {
        const btStagger = ((i % totalBots) / totalBots) * profile.btIntervalSec;
        const agent = new BotBehaviorAgent(bot.id, profile, this.pathfinder, btStagger);
        agent.reset(bot);
        this.agents.set(bot.id, agent);
        this.pathfinder.registerBot(bot.id, i, totalBots);
      }
    }
  }

  private buildDebugInfo(
    brawler: BrawlerState,
    btStatus: string,
    activeNode: string,
    intent: string,
    targetId: string | null,
    targetPos: { x: number; y: number } | null,
    path: { x: number; y: number }[],
    dangerScore: number
  ): BotDebugInfo {
    return {
      btStatus,
      activeNode,
      intent,
      targetId,
      targetPos: targetPos ? { x: targetPos.x, y: targetPos.y } : null,
      path: path.map((wp) => ({ x: wp.x, y: wp.y })),
      dangerScore,
      ammoPct: brawler.maxAmmo > 0 ? Math.max(0, Math.min(1, brawler.ammo / brawler.maxAmmo)) : 0,
      superReady: brawler.superCharge >= 1,
    };
  }
}
