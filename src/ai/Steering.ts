import {
  ArriveBehavior,
  FleeBehavior,
  SeekBehavior,
  SeparationBehavior,
  Smoother,
  Vector3,
  Vehicle,
} from 'yuka';
import { getClassDef } from '../data/classes';
import { GRID_HEIGHT, GRID_WIDTH, TILE_SIZE, tileToWorldCenter } from '../data/maps';
import type { BrawlerState, TileType, Vec2 } from '../types';

export type SteeringMode = 'seek' | 'arrive' | 'flee' | 'hold';

export interface SteeringRequest {
  mode: SteeringMode;
  path: Vec2[];
  targetPos: Vec2 | null;
  fleePos: Vec2 | null;
  /** Optional lateral strafe bias (-1..1) for combat kiting/dodging */
  strafeSign?: number;
  strafeWeight?: number;
  arriveTolerance?: number;
}

interface BotSteeringAgent {
  vehicle: Vehicle;
  seek: SeekBehavior;
  arrive: ArriveBehavior;
  flee: FleeBehavior;
  separation: SeparationBehavior;
  smoother: Smoother;
  waypointIndex: number;
  lastPathRef: Vec2[] | null;
  lastProgressX: number;
  lastProgressY: number;
  stuckTimer: number;
  unstuckTimer: number;
  unstuckX: number;
  unstuckY: number;
  needsRepath: boolean;
}

const NEIGHBOR_RADIUS_PX = 96;
const WAYPOINT_REACH_RADIUS_PX = 30;
const FINAL_STOP_RADIUS_PX = 14;
const WALL_FEELER_DIST_PX = 34;
const WALL_REPEL_DIST_PX = 25;
const STUCK_WINDOW_SEC = 0.55;
const STUCK_MIN_MOVE_PX = 14;
const UNSTUCK_DURATION_SEC = 0.55;
const UNSTUCK_CLEARANCE_PX = 21;

/**
 * 60 Hz Yuka steering controller that combines path waypoint following
 * (Seek / Arrive), hazard/threat evasion (Flee), ally/enemy Separation,
 * and local wall-corner avoidance into normalized (moveX, moveY) inputs.
 */
export class SteeringSystem {
  private readonly agents = new Map<string, BotSteeringAgent>();
  private readonly allVehicles = new Map<string, Vehicle>();
  private readonly tempForce = new Vector3();
  private readonly tempSmooth = new Vector3();

  public reset(): void {
    this.agents.clear();
    this.allVehicles.clear();
  }

  /**
   * Syncs Yuka Vehicle positions & velocities for all alive brawlers (including
   * the human player so bots also steer cleanly around them).
   */
  public syncEntities(brawlers: readonly BrawlerState[]): void {
    const aliveIds = new Set<string>();

    for (const b of brawlers) {
      if (!b.alive) continue;
      aliveIds.add(b.id);

      let vehicle = this.allVehicles.get(b.id);
      if (!vehicle) {
        vehicle = new Vehicle();
        vehicle.name = b.id;
        vehicle.boundingRadius = b.radius ?? 19.2;
        vehicle.neighborhoodRadius = NEIGHBOR_RADIUS_PX;
        vehicle.mass = 1;
        this.allVehicles.set(b.id, vehicle);
      }

      const classDef = getClassDef(b.classId);
      vehicle.position.set(b.x, b.y, 0);
      vehicle.velocity.set(b.vx, b.vy, 0);
      vehicle.maxSpeed = classDef.moveSpeed;
      vehicle.maxForce = classDef.moveSpeed * 6;
      vehicle.active = true;
    }

    for (const [id, vehicle] of this.allVehicles) {
      if (!aliveIds.has(id)) {
        vehicle.active = false;
        const agent = this.agents.get(id);
        if (agent) {
          agent.stuckTimer = 0;
          agent.unstuckTimer = 0;
          agent.needsRepath = false;
        }
      }
    }
  }

  /**
   * Returns true (and clears the flag) if this bot triggered an unstuck maneuver
   * and should immediately force a fresh EasyStarJS A* path.
   */
  public consumeNeedsRepath(botId: string): boolean {
    const agent = this.agents.get(botId);
    if (!agent || !agent.needsRepath) return false;
    agent.needsRepath = false;
    agent.lastPathRef = null;
    agent.waypointIndex = 0;
    return true;
  }

  /**
   * Computes normalized (moveX, moveY) movement inputs for a single bot at 60 Hz.
   */
  public computeMove(
    bot: BrawlerState,
    brawlers: readonly BrawlerState[],
    grid: TileType[][],
    req: SteeringRequest,
    dt: number
  ): Vec2 {
    const agent = this.getOrCreateAgent(bot);
    const vehicle = agent.vehicle;

    if (req.mode === 'hold') {
      agent.stuckTimer = 0;
      agent.unstuckTimer = 0;
      agent.lastProgressX = bot.x;
      agent.lastProgressY = bot.y;
    }

    // Active unstuck maneuver: steer directly to the chosen clear neighbor tile center
    if (agent.unstuckTimer > 0 && req.mode !== 'hold') {
      agent.unstuckTimer = Math.max(0, agent.unstuckTimer - dt);
      const udx = agent.unstuckX - bot.x;
      const udy = agent.unstuckY - bot.y;
      const uDist = Math.hypot(udx, udy);
      if (uDist > 4) {
        return { x: udx / uDist, y: udy / uDist };
      }
      agent.unstuckTimer = 0;
    }

    // Populate Yuka neighbor list for SeparationBehavior
    vehicle.neighbors.length = 0;
    const neighborRadiusSq = NEIGHBOR_RADIUS_PX * NEIGHBOR_RADIUS_PX;
    for (const other of brawlers) {
      if (!other.alive || other.id === bot.id) continue;
      const dx = other.x - bot.x;
      const dy = other.y - bot.y;
      if (dx * dx + dy * dy <= neighborRadiusSq) {
        const otherVehicle = this.allVehicles.get(other.id);
        if (otherVehicle) {
          vehicle.neighbors.push(otherVehicle);
        }
      }
    }

    // Track waypoint progression along the current A* path
    const waypoint = this.selectCurrentWaypoint(bot, agent, req);

    agent.seek.active = false;
    agent.arrive.active = false;
    agent.flee.active = false;
    agent.separation.active = vehicle.neighbors.length > 0;
    agent.separation.weight = 6500;

    if (req.mode === 'hold') {
      if (req.targetPos) {
        const distToHold = Math.hypot(req.targetPos.x - bot.x, req.targetPos.y - bot.y);
        if (distToHold > FINAL_STOP_RADIUS_PX) {
          agent.arrive.active = true;
          agent.arrive.target.set(req.targetPos.x, req.targetPos.y, 0);
          agent.arrive.tolerance = req.arriveTolerance ?? 8;
        } else {
          // Completely still inside bush or at hold point (only nudge if crowded)
          if (vehicle.neighbors.length === 0) {
            return { x: 0, y: 0 };
          }
        }
      } else if (vehicle.neighbors.length === 0) {
        return { x: 0, y: 0 };
      }
    } else if (req.mode === 'arrive' && waypoint) {
      const isFinal =
        req.path.length === 0 || agent.waypointIndex >= req.path.length - 1;
      if (isFinal) {
        const dist = Math.hypot(waypoint.x - bot.x, waypoint.y - bot.y);
        if (dist <= (req.arriveTolerance ?? FINAL_STOP_RADIUS_PX) && !req.fleePos) {
          agent.stuckTimer = 0;
          agent.lastProgressX = bot.x;
          agent.lastProgressY = bot.y;
          return { x: 0, y: 0 };
        }
        agent.arrive.active = true;
        agent.arrive.weight = 1.0;
        agent.arrive.target.set(waypoint.x, waypoint.y, 0);
        agent.arrive.deceleration = 2.5;
        agent.arrive.tolerance = req.arriveTolerance ?? 6;
      } else {
        agent.seek.active = true;
        agent.seek.weight = 1.0;
        agent.seek.target.set(waypoint.x, waypoint.y, 0);
      }
    } else if (req.mode === 'seek' && waypoint) {
      agent.seek.active = true;
      agent.seek.weight = 1.0;
      agent.seek.target.set(waypoint.x, waypoint.y, 0);
    }

    if (req.fleePos) {
      agent.flee.active = true;
      agent.flee.weight = req.mode === 'flee' ? 1.45 : 0.9;
      agent.flee.panicDistance = 320;
      agent.flee.target.set(req.fleePos.x, req.fleePos.y, 0);
    }

    // Calculate combined Yuka steering force
    this.tempForce.set(0, 0, 0);
    vehicle.steering.calculate(Math.max(1 / 120, dt), this.tempForce);

    // Combine with current velocity direction scaled toward desired speed
    let vx = vehicle.velocity.x + this.tempForce.x * dt;
    let vy = vehicle.velocity.y + this.tempForce.y * dt;

    // If velocity was zero (e.g., starting from rest), ensure immediate responsiveness from steering force
    if (Math.hypot(vx, vy) < 12 && Math.hypot(this.tempForce.x, this.tempForce.y) > 1) {
      vx = this.tempForce.x;
      vy = this.tempForce.y;
    }

    // Add optional lateral strafing during ranged combat
    if (req.strafeSign && req.strafeWeight && req.targetPos) {
      const toTargetX = req.targetPos.x - bot.x;
      const toTargetY = req.targetPos.y - bot.y;
      const len = Math.hypot(toTargetX, toTargetY);
      if (len > 1) {
        const perpX = (-toTargetY / len) * req.strafeSign;
        const perpY = (toTargetX / len) * req.strafeSign;
        vx += perpX * vehicle.maxSpeed * req.strafeWeight;
        vy += perpY * vehicle.maxSpeed * req.strafeWeight;
      }
    }

    // Add local wall/crate avoidance feelers so bots glide around corners cleanly
    const wallAvoid = this.computeWallAvoidance(bot, vx, vy, grid);
    vx += wallAvoid.x * vehicle.maxSpeed * 1.15;
    vy += wallAvoid.y * vehicle.maxSpeed * 1.15;

    // Smooth steering output across recent frames to prevent oscillation
    this.tempForce.set(vx, vy, 0);
    agent.smoother.calculate(this.tempForce, this.tempSmooth);

    const outX = this.tempSmooth.x;
    const outY = this.tempSmooth.y;
    const mag = Math.hypot(outX, outY);
    if (mag < 4) {
      return { x: 0, y: 0 };
    }

    // Convert to normalized [-1, 1] movement input; scale down smoothly when arriving close
    let scale = 1.0;
    if (req.mode === 'arrive' && req.targetPos) {
      const distToGoal = Math.hypot(req.targetPos.x - bot.x, req.targetPos.y - bot.y);
      if (distToGoal < 48) {
        scale = Math.max(0.25, distToGoal / 48);
      }
    }

    // Stuck detection when actively trying to navigate (req.mode !== 'hold')
    if (req.mode !== 'hold') {
      agent.stuckTimer += dt;
      if (agent.stuckTimer >= STUCK_WINDOW_SEC) {
        const movedDist = Math.hypot(
          bot.x - agent.lastProgressX,
          bot.y - agent.lastProgressY
        );
        agent.lastProgressX = bot.x;
        agent.lastProgressY = bot.y;
        agent.stuckTimer = 0;

        if (movedDist < STUCK_MIN_MOVE_PX) {
          const escapeTileCenter = this.findBestUnstuckNeighbor(bot, grid, req.targetPos);
          if (escapeTileCenter) {
            agent.unstuckTimer = UNSTUCK_DURATION_SEC;
            agent.unstuckX = escapeTileCenter.x;
            agent.unstuckY = escapeTileCenter.y;
            agent.needsRepath = true;
            const udx = escapeTileCenter.x - bot.x;
            const udy = escapeTileCenter.y - bot.y;
            const uDist = Math.hypot(udx, udy);
            if (uDist > 1) {
              return { x: udx / uDist, y: udy / uDist };
            }
          } else {
            agent.needsRepath = true;
          }
        }
      }
    }

    return {
      x: (outX / mag) * scale,
      y: (outY / mag) * scale,
    };
  }

  private getOrCreateAgent(bot: BrawlerState): BotSteeringAgent {
    let agent = this.agents.get(bot.id);
    let vehicle = this.allVehicles.get(bot.id);
    if (!vehicle) {
      vehicle = new Vehicle();
      vehicle.name = bot.id;
      vehicle.boundingRadius = bot.radius ?? 19.2;
      vehicle.neighborhoodRadius = NEIGHBOR_RADIUS_PX;
      vehicle.position.set(bot.x, bot.y, 0);
      this.allVehicles.set(bot.id, vehicle);
    }

    if (!agent) {
      const seek = new SeekBehavior();
      const arrive = new ArriveBehavior(new Vector3(), 2.5, 6);
      const flee = new FleeBehavior(new Vector3(), 300);
      const separation = new SeparationBehavior();

      seek.active = false;
      arrive.active = false;
      flee.active = false;
      separation.active = true;
      separation.weight = 6500;

      vehicle.steering.add(seek);
      vehicle.steering.add(arrive);
      vehicle.steering.add(flee);
      vehicle.steering.add(separation);

      agent = {
        vehicle,
        seek,
        arrive,
        flee,
        separation,
        smoother: new Smoother(3),
        waypointIndex: 0,
        lastPathRef: null,
        lastProgressX: bot.x,
        lastProgressY: bot.y,
        stuckTimer: 0,
        unstuckTimer: 0,
        unstuckX: bot.x,
        unstuckY: bot.y,
        needsRepath: false,
      };
      this.agents.set(bot.id, agent);
    }

    return agent;
  }

  private findBestUnstuckNeighbor(
    bot: BrawlerState,
    grid: TileType[][],
    targetPos: Vec2 | null
  ): Vec2 | null {
    const col = Math.floor(bot.x / TILE_SIZE);
    const row = Math.floor(bot.y / TILE_SIZE);
    let best: Vec2 | null = null;
    let bestScore = -Infinity;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nc = col + dx;
        const nr = row + dy;
        if (nc < 0 || nc >= GRID_WIDTH || nr < 0 || nr >= GRID_HEIGHT) continue;
        const tile = grid[nr]?.[nc];
        if (tile !== 0 && tile !== 3 && tile !== 4) continue;

        // Prevent diagonal corner clipping when adjacent orthogonal tile is blocked
        if (dx !== 0 && dy !== 0) {
          const adj1 = grid[row]?.[nc];
          const adj2 = grid[nr]?.[col];
          const adj1Ok = adj1 === 0 || adj1 === 3 || adj1 === 4;
          const adj2Ok = adj2 === 0 || adj2 === 3 || adj2 === 4;
          if (!adj1Ok || !adj2Ok) continue;
        }

        const center = tileToWorldCenter(nc, nr);
        if (!this.hasCircleClearance(center.x, center.y, UNSTUCK_CLEARANCE_PX, grid)) {
          continue;
        }

        const distFromBot = Math.hypot(center.x - bot.x, center.y - bot.y);
        if (distFromBot < 12) continue;

        // Prefer open tiles with maximum neighboring walkability + loose progress toward target
        let openNeighbors = 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const nt = grid[nr + oy]?.[nc + ox];
            if (nt === 0 || nt === 3 || nt === 4) openNeighbors++;
          }
        }

        let score = openNeighbors * 20 + (dx === 0 || dy === 0 ? 15 : 0);
        if (targetPos) {
          const toTargetX = targetPos.x - bot.x;
          const toTargetY = targetPos.y - bot.y;
          const toTargetLen = Math.hypot(toTargetX, toTargetY);
          if (toTargetLen > 1) {
            const dot =
              ((center.x - bot.x) / distFromBot) * (toTargetX / toTargetLen) +
              ((center.y - bot.y) / distFromBot) * (toTargetY / toTargetLen);
            score += dot * 25;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          best = center;
        }
      }
    }

    return best;
  }

  private hasCircleClearance(
    x: number,
    y: number,
    radiusPx: number,
    grid: TileType[][]
  ): boolean {
    if (
      x - radiusPx < 0 ||
      x + radiusPx >= GRID_WIDTH * TILE_SIZE ||
      y - radiusPx < 0 ||
      y + radiusPx >= GRID_HEIGHT * TILE_SIZE
    ) {
      return false;
    }

    const minCol = Math.floor((x - radiusPx) / TILE_SIZE);
    const maxCol = Math.floor((x + radiusPx) / TILE_SIZE);
    const minRow = Math.floor((y - radiusPx) / TILE_SIZE);
    const maxRow = Math.floor((y + radiusPx) / TILE_SIZE);

    for (let r = minRow; r <= maxRow; r++) {
      for (let c = minCol; c <= maxCol; c++) {
        const tile = grid[r]?.[c];
        if (tile !== 0 && tile !== 3 && tile !== 4) {
          const rx = Math.max(c * TILE_SIZE, Math.min(x, (c + 1) * TILE_SIZE));
          const ry = Math.max(r * TILE_SIZE, Math.min(y, (r + 1) * TILE_SIZE));
          const dx = x - rx;
          const dy = y - ry;
          if (dx * dx + dy * dy < radiusPx * radiusPx) {
            return false;
          }
        }
      }
    }
    return true;
  }

  private selectCurrentWaypoint(
    bot: BrawlerState,
    agent: BotSteeringAgent,
    req: SteeringRequest
  ): Vec2 | null {
    const path = req.path;
    if (path.length === 0) {
      agent.waypointIndex = 0;
      agent.lastPathRef = null;
      return req.targetPos;
    }

    if (agent.lastPathRef !== path) {
      agent.lastPathRef = path;
      // Pick closest forward waypoint so newly returned async paths don't pull backward
      let bestIdx = 0;
      let bestDistSq = Infinity;
      for (let i = 0; i < path.length; i++) {
        const wp = path[i];
        const dx = wp.x - bot.x;
        const dy = wp.y - bot.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
      if (
        bestIdx < path.length - 1 &&
        bestDistSq < WAYPOINT_REACH_RADIUS_PX * WAYPOINT_REACH_RADIUS_PX
      ) {
        bestIdx++;
      }
      agent.waypointIndex = bestIdx;
    }

    while (agent.waypointIndex < path.length - 1) {
      const wp = path[agent.waypointIndex];
      const dist = Math.hypot(wp.x - bot.x, wp.y - bot.y);
      if (dist <= WAYPOINT_REACH_RADIUS_PX) {
        agent.waypointIndex++;
      } else {
        break;
      }
    }

    return path[agent.waypointIndex] ?? req.targetPos;
  }

  /**
   * Computes local wall/crate repulsion + forward whisker avoidance so bots
   * slide cleanly around corners without hugging walls.
   */
  private computeWallAvoidance(
    bot: BrawlerState,
    desiredVx: number,
    desiredVy: number,
    grid: TileType[][]
  ): Vec2 {
    if (grid.length === 0) return { x: 0, y: 0 };

    let avoidX = 0;
    let avoidY = 0;

    // 1. Short-range radial push from adjacent solid tiles (wall 1 or crate 2)
    const botCol = Math.floor(bot.x / TILE_SIZE);
    const botRow = Math.floor(bot.y / TILE_SIZE);

    for (let r = botRow - 1; r <= botRow + 1; r++) {
      for (let c = botCol - 1; c <= botCol + 1; c++) {
        const isSolid =
          r < 0 ||
          r >= GRID_HEIGHT ||
          c < 0 ||
          c >= GRID_WIDTH ||
          grid[r]?.[c] === 1 ||
          grid[r]?.[c] === 2;
        if (!isSolid) continue;

        const closestX = Math.max(c * TILE_SIZE, Math.min(bot.x, (c + 1) * TILE_SIZE));
        const closestY = Math.max(r * TILE_SIZE, Math.min(bot.y, (r + 1) * TILE_SIZE));
        const dx = bot.x - closestX;
        const dy = bot.y - closestY;
        const dist = Math.hypot(dx, dy);

        if (dist < WALL_REPEL_DIST_PX && dist > 0.001) {
          const strength = (WALL_REPEL_DIST_PX - dist) / WALL_REPEL_DIST_PX;
          avoidX += (dx / dist) * strength * 1.4;
          avoidY += (dy / dist) * strength * 1.4;
        }
      }
    }

    // 2. Forward whisker rays (left/right feelers) to steer around corners proactively
    const speed = Math.hypot(desiredVx, desiredVy);
    if (speed > 1) {
      const heading = Math.atan2(desiredVy, desiredVx);
      const leftAngle = heading - 0.55;
      const rightAngle = heading + 0.55;
      const leftBlocked = this.isPointBlocked(
        bot.x + Math.cos(leftAngle) * WALL_FEELER_DIST_PX,
        bot.y + Math.sin(leftAngle) * WALL_FEELER_DIST_PX,
        grid
      );
      const rightBlocked = this.isPointBlocked(
        bot.x + Math.cos(rightAngle) * WALL_FEELER_DIST_PX,
        bot.y + Math.sin(rightAngle) * WALL_FEELER_DIST_PX,
        grid
      );

      if (leftBlocked && !rightBlocked) {
        const steerAngle = heading + Math.PI * 0.45;
        avoidX += Math.cos(steerAngle) * 0.95;
        avoidY += Math.sin(steerAngle) * 0.95;
      } else if (rightBlocked && !leftBlocked) {
        const steerAngle = heading - Math.PI * 0.45;
        avoidX += Math.cos(steerAngle) * 0.95;
        avoidY += Math.sin(steerAngle) * 0.95;
      }
    }

    const len = Math.hypot(avoidX, avoidY);
    if (len > 1) {
      avoidX /= len;
      avoidY /= len;
    }
    return { x: avoidX, y: avoidY };
  }

  private isPointBlocked(x: number, y: number, grid: TileType[][]): boolean {
    if (
      x < 10 ||
      x >= GRID_WIDTH * TILE_SIZE - 10 ||
      y < 10 ||
      y >= GRID_HEIGHT * TILE_SIZE - 10
    ) {
      return true;
    }
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    const tile = grid[r]?.[c];
    return tile === 1 || tile === 2;
  }
}
