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
  Vec2,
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

function createInputState(aimAngle = -Math.PI * 0.5): InputState {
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

function setIdleInput(input: InputState, aimAngle: number): void {
  input.moveX = 0;
  input.moveY = 0;
  input.aimX = Math.cos(aimAngle);
  input.aimY = Math.sin(aimAngle);
  input.aimAngle = aimAngle;
  input.isAiming = false;
  input.attackPressed = false;
  input.attackJustPressed = false;
  input.superPressed = false;
  input.superJustPressed = false;
  input.flashJustPressed = false;
  input.gadgetJustPressed = false;
  input.autoAim = false;
}

function createDebugInfo(): BotDebugInfo {
  return {
    btStatus: 'READY',
    activeNode: 'wait',
    intent: 'initializing',
    targetId: null,
    targetPos: null,
    path: [],
    dangerScore: 0,
    ammoPct: 1,
    superReady: false,
  };
}

/**
 * Orchestrates the 3-layer Bot AI pipeline (EasyStar A* staggered @ ~3.5 Hz,
 * Mistreevous BehaviorTree @ 8-12 Hz, Yuka Steering @ 60 Hz) with pooled per-bot
 * InputState & BotDebugInfo structs for ultra-low CPU & zero GC spikes.
 */
export class BotManager {
  private readonly pathfinder: Pathfinder;
  private readonly steering: SteeringSystem;
  private readonly agents = new Map<string, BotBehaviorAgent>();
  private readonly inputs = new Map<string, InputState>();
  private readonly debugInfos = new Map<string, BotDebugInfo>();
  private readonly activeBotIds = new Set<string>();
  private readonly scratchBots: BrawlerState[] = [];
  private readonly scratchStartPos: Vec2 = { x: 0, y: 0 };
  private activeDifficulty: BotDifficulty = 'normal';
  private gridInitialized = false;

  constructor(iterationsPerCalculation = 80) {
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
    this.debugInfos.clear();
    this.activeBotIds.clear();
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
   * Explicitly syncs grid updates (e.g., when crates are destroyed or restored).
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
   * a map of `botId -> InputState` while updating `brawler.aiDebug` in place.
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
      for (let i = 0; i < state.brawlers.length; i++) {
        const brawler = state.brawlers[i];
        if (brawler.isPlayer) continue;
        const input = this.getOrCreateInput(brawler.id, brawler.aimAngle);
        setIdleInput(input, brawler.aimAngle);
        brawler.aiDebug = this.updateDebugInfo(
          brawler,
          state.phase.toUpperCase(),
          'wait',
          state.phase,
          null,
          null,
          [],
          0
        );
      }
      return this.inputs;
    }

    // Advance staggered EasyStar path calculations
    this.pathfinder.tick(dt);

    for (let i = 0; i < state.brawlers.length; i++) {
      const brawler = state.brawlers[i];
      if (brawler.isPlayer) continue;

      const agent = this.agents.get(brawler.id);
      if (!agent) continue;

      const decision = agent.update(state, brawler, dt);

      let moveX = 0;
      let moveY = 0;
      if (brawler.alive && brawler.stunTimer <= 0 && brawler.jumpAirTimer <= 0) {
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
          this.scratchStartPos.x = brawler.x;
          this.scratchStartPos.y = brawler.y;
          decision.steering.path = this.pathfinder.requestPath(
            brawler.id,
            this.scratchStartPos,
            decision.steering.targetPos,
            true
          );
        }
      }

      const input = this.getOrCreateInput(brawler.id, decision.aimAngle);
      input.moveX = moveX;
      input.moveY = moveY;
      input.aimX = Math.cos(decision.aimAngle);
      input.aimY = Math.sin(decision.aimAngle);
      input.aimAngle = decision.aimAngle;
      input.isAiming = decision.wantAttack || decision.wantSuper || decision.wantFlash;
      input.attackPressed = decision.wantAttack;
      input.attackJustPressed = decision.wantAttack;
      input.superPressed = decision.wantSuper;
      input.superJustPressed = decision.wantSuper;
      input.flashJustPressed = decision.wantFlash;
      input.gadgetJustPressed = decision.wantGadget;
      input.autoAim = false;

      brawler.aiDebug = this.updateDebugInfo(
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

  private getOrCreateInput(botId: string, aimAngle: number): InputState {
    let input = this.inputs.get(botId);
    if (!input) {
      input = createInputState(aimAngle);
      this.inputs.set(botId, input);
    }
    return input;
  }

  private ensureBotsRegistered(state: MatchState): void {
    this.activeBotIds.clear();
    this.scratchBots.length = 0;

    for (let i = 0; i < state.brawlers.length; i++) {
      const b = state.brawlers[i];
      if (b.isPlayer) continue;
      this.activeBotIds.add(b.id);
      this.scratchBots.push(b);
    }

    // Prune bots that are no longer in state.brawlers (e.g. cleared Horde wave zombies)
    for (const existingId of this.agents.keys()) {
      if (!this.activeBotIds.has(existingId)) {
        this.agents.delete(existingId);
        this.inputs.delete(existingId);
        this.debugInfos.delete(existingId);
        this.pathfinder.clearBot(existingId);
      }
    }

    const totalBots = Math.max(1, this.scratchBots.length);
    const profile = getDifficultyProfile(state.config.difficulty);

    // Interleave Blue/Red stagger indices symmetrically so neither team has frame-0 timing bias
    let blueSlot = 0;
    let redSlot = 0;
    for (let i = 0; i < this.scratchBots.length; i++) {
      const bot = this.scratchBots[i];
      const staggerIdx =
        bot.team === 'blue' ? blueSlot++ * 2 : redSlot++ * 2 + 1;
      if (!this.agents.has(bot.id)) {
        const btStagger = ((staggerIdx % totalBots) / totalBots) * profile.btIntervalSec;
        const agent = new BotBehaviorAgent(bot.id, profile, this.pathfinder, btStagger);
        agent.reset(bot);
        this.agents.set(bot.id, agent);
        this.pathfinder.registerBot(bot.id, staggerIdx, totalBots);
      }
    }
  }

  private updateDebugInfo(
    brawler: BrawlerState,
    btStatus: string,
    activeNode: string,
    intent: string,
    targetId: string | null,
    targetPos: Vec2 | null,
    path: Vec2[],
    dangerScore: number
  ): BotDebugInfo {
    let info = this.debugInfos.get(brawler.id);
    if (!info) {
      info = createDebugInfo();
      this.debugInfos.set(brawler.id, info);
    }
    info.btStatus = btStatus;
    info.activeNode = activeNode;
    info.intent = intent;
    info.targetId = targetId;
    if (targetPos) {
      if (!info.targetPos) {
        info.targetPos = { x: targetPos.x, y: targetPos.y };
      } else {
        info.targetPos.x = targetPos.x;
        info.targetPos.y = targetPos.y;
      }
    } else {
      info.targetPos = null;
    }
    info.path = path;
    info.dangerScore = dangerScore;
    info.ammoPct =
      brawler.maxAmmo > 0 ? Math.max(0, Math.min(1, brawler.ammo / brawler.maxAmmo)) : 0;
    info.superReady = brawler.superCharge >= 1;
    return info;
  }
}
