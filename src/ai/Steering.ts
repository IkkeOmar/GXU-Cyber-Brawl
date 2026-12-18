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

const NEIGHBOR_RADIUS_PX = 84;
const WAYPOINT_REACH_RADIUS_PX = 28;
const FINAL_STOP_RADIUS_PX = 14;
const WALL_FEELER_DIST_PX = 30;
const WALL_REPEL_DIST_PX = 21.5;
const STUCK_WINDOW_SEC = 0.52;
const STUCK_MIN_MOVE_PX = 16;
const UNSTUCK_DURATION_SEC = 0.48;
const UNSTUCK_CLEARANCE_PX = 20.5;
const SEPARATION_WEIGHT = 3800;

/**
 * 60 Hz Yuka steering controller that combines path waypoint following
 * (Seek / Arrive), hazard/threat evasion (Flee), ally/enemy Separation,
 * and wall-corner gliding into normalized (moveX, moveY) inputs with
 * zero per-tick object allocations.
 */
export class SteeringSystem {
  private readonly agents = new Map<string, BotSteeringAgent>();
  private readonly allVehicles = new Map<string, Vehicle>();
  private readonly aliveIdSet = new Set<string>();
  private readonly tempForce = new Vector3();
  private readonly tempSmooth = new Vector3();
  private readonly wallAvoidScratch: Vec2 = { x: 0, y: 0 };
  private readonly moveOut: Vec2 = { x: 0, y: 0 };

  public reset(): void {
    this.agents.clear();
    this.allVehicles.clear();
    this.aliveIdSet.clear();
  }

  /**
   * Syncs Yuka Vehicle positions & velocities for all alive brawlers (including
   * the human player so bots also steer cleanly around them).
   */
  public syncEntities(brawlers: readonly BrawlerState[]): void {
    this.aliveIdSet.clear();

    for (let i = 0; i < brawlers.length; i++) {
      const b = brawlers[i];
      if (!b.alive) continue;
      this.aliveIdSet.add(b.id);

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
      if (!this.aliveIdSet.has(id)) {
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
   * Note: returns a shared scratch Vec2 — caller must read x/y before the next computeMove call.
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

    // Airborne on a Jump Pad: no steering, reset stuck timers so flight isn't flagged stuck
    if (bot.jumpAirTimer > 0) {
      agent.stuckTimer = 0;
      agent.unstuckTimer = 0;
      agent.lastProgressX = bot.x;
      agent.lastProgressY = bot.y;
      agent.lastPathRef = null;
      this.moveOut.x = 0;
      this.moveOut.y = 0;
      return this.moveOut;
    }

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
      if (uDist > 5) {
        this.moveOut.x = udx / uDist;
        this.moveOut.y = udy / uDist;
        return this.moveOut;
      }
      agent.unstuckTimer = 0;
    }

    // Populate Yuka neighbor list for SeparationBehavior (exclude airborne brawlers)
    vehicle.neighbors.length = 0;
    const neighborRadiusSq = NEIGHBOR_RADIUS_PX * NEIGHBOR_RADIUS_PX;
    for (let i = 0; i < brawlers.length; i++) {
      const other = brawlers[i];
      if (!other.alive || other.id === bot.id || other.jumpAirTimer > 0) continue;
      const dx = other.x - bot.x;
      const dy = other.y - bot.y;
      if (dx * dx + dy * dy <= neighborRadiusSq) {
        const otherVehicle = this.allVehicles.get(other.id);
        if (otherVehicle) {
          vehicle.neighbors.push(otherVehicle);
        }
      }
    }

    // Track waypoint progression along the current A* path safely (never jump across walls)
    const waypoint = this.selectCurrentWaypoint(bot, agent, req, grid);

    agent.seek.active = false;
    agent.arrive.active = false;
    agent.flee.active = false;
    agent.separation.active = vehicle.neighbors.length > 0;
    agent.separation.weight = req.mode === 'flee' ? SEPARATION_WEIGHT * 0.55 : SEPARATION_WEIGHT;

    if (req.mode === 'hold') {
      if (req.targetPos) {
        const distToHold = Math.hypot(req.targetPos.x - bot.x, req.targetPos.y - bot.y);
        if (distToHold > FINAL_STOP_RADIUS_PX) {
          agent.arrive.active = true;
          agent.arrive.target.set(req.targetPos.x, req.targetPos.y, 0);
          agent.arrive.tolerance = req.arriveTolerance ?? 8;
        } else if (vehicle.neighbors.length === 0) {
          this.moveOut.x = 0;
          this.moveOut.y = 0;
          return this.moveOut;
        }
      } else if (vehicle.neighbors.length === 0) {
        this.moveOut.x = 0;
        this.moveOut.y = 0;
        return this.moveOut;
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
          this.moveOut.x = 0;
          this.moveOut.y = 0;
          return this.moveOut;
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
      agent.flee.weight = req.mode === 'flee' ? 1.35 : 0.85;
      agent.flee.panicDistance = 320;
      agent.flee.target.set(req.fleePos.x, req.fleePos.y, 0);
    }

    // Calculate combined Yuka steering force
    this.tempForce.set(0, 0, 0);
    vehicle.steering.calculate(Math.max(1 / 120, dt), this.tempForce);

    // Combine with current velocity direction scaled toward desired speed
    let vx = vehicle.velocity.x + this.tempForce.x * dt;
    let vy = vehicle.velocity.y + this.tempForce.y * dt;

    // Immediate responsiveness from rest
    if (Math.hypot(vx, vy) < 12 && Math.hypot(this.tempForce.x, this.tempForce.y) > 1) {
      vx = this.tempForce.x;
      vy = this.tempForce.y;
    }

    // Add wall-aware lateral strafing during ranged combat (never strafe directly into a wall)
    if (req.strafeSign && req.strafeWeight && req.targetPos) {
      const toTargetX = req.targetPos.x - bot.x;
      const toTargetY = req.targetPos.y - bot.y;
      const len = Math.hypot(toTargetX, toTargetY);
      if (len > 1) {
        let perpX = (-toTargetY / len) * req.strafeSign;
        let perpY = (toTargetX / len) * req.strafeSign;
        const probeDist = 28;
        if (this.isPointBlocked(bot.x + perpX * probeDist, bot.y + perpY * probeDist, grid)) {
          // Flip strafe direction if blocked on chosen side; cancel if both sides are tight
          if (!this.isPointBlocked(bot.x - perpX * probeDist, bot.y - perpY * probeDist, grid)) {
            perpX = -perpX;
            perpY = -perpY;
          } else {
            perpX = 0;
            perpY = 0;
          }
        }
        vx += perpX * vehicle.maxSpeed * req.strafeWeight;
        vy += perpY * vehicle.maxSpeed * req.strafeWeight;
      }
    }

    // Gentle wall/crate avoidance feelers so bots glide around corners without oscillating
    this.computeWallAvoidance(bot, vx, vy, grid, this.wallAvoidScratch);
    vx += this.wallAvoidScratch.x * vehicle.maxSpeed * 0.78;
    vy += this.wallAvoidScratch.y * vehicle.maxSpeed * 0.78;

    // Smooth steering output across recent frames to prevent micro-jitter
    this.tempForce.set(vx, vy, 0);
    agent.smoother.calculate(this.tempForce, this.tempSmooth);

    const outX = this.tempSmooth.x;
    const outY = this.tempSmooth.y;
    const mag = Math.hypot(outX, outY);

    // Stuck & oscillation detection when actively navigating (runs BEFORE mag < 4
    // so balanced opposing forces near a wall corner still trigger unstuck recovery!)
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
          // If already close to an arrive destination without fleeing, settle cleanly
          // instead of fighting teammate separation in a micro-equilibrium.
          if (req.mode === 'arrive' && !req.fleePos && req.targetPos) {
            const dGoal = Math.hypot(req.targetPos.x - bot.x, req.targetPos.y - bot.y);
            if (dGoal <= Math.max(40, (req.arriveTolerance ?? 20) + 18)) {
              agent.stuckTimer = 0;
              this.moveOut.x = 0;
              this.moveOut.y = 0;
              return this.moveOut;
            }
          }
          const escapeTileCenter = this.findBestUnstuckNeighbor(bot, grid, req.targetPos);
          // Reset smoother history so stale oscillating vectors don't fight the escape
          agent.smoother = new Smoother(3);
          if (escapeTileCenter) {
            agent.unstuckTimer = UNSTUCK_DURATION_SEC;
            agent.unstuckX = escapeTileCenter.x;
            agent.unstuckY = escapeTileCenter.y;
            agent.needsRepath = true;
            const udx = escapeTileCenter.x - bot.x;
            const udy = escapeTileCenter.y - bot.y;
            const uDist = Math.hypot(udx, udy);
            if (uDist > 1) {
              this.moveOut.x = udx / uDist;
              this.moveOut.y = udy / uDist;
              return this.moveOut;
            }
          } else {
            agent.needsRepath = true;
          }
        }
      }
    }

    if (mag < 4) {
      // If trying to reach a distant waypoint and forces cancelled out, nudge toward waypoint
      if (req.mode !== 'hold' && waypoint) {
        const wdx = waypoint.x - bot.x;
        const wdy = waypoint.y - bot.y;
        const wDist = Math.hypot(wdx, wdy);
        if (wDist > 20) {
          this.moveOut.x = wdx / wDist;
          this.moveOut.y = wdy / wDist;
          return this.moveOut;
        }
      }
      this.moveOut.x = 0;
      this.moveOut.y = 0;
      return this.moveOut;
    }

    // Convert to normalized [-1, 1] movement input; scale down smoothly when arriving close
    let scale = 1.0;
    if (req.mode === 'arrive' && req.targetPos) {
      const distToGoal = Math.hypot(req.targetPos.x - bot.x, req.targetPos.y - bot.y);
      if (distToGoal < 44) {
        scale = Math.max(0.28, distToGoal / 44);
      }
    }

    this.moveOut.x = (outX / mag) * scale;
    this.moveOut.y = (outY / mag) * scale;
    return this.moveOut;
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
      separation.weight = SEPARATION_WEIGHT;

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

        let openNeighbors = 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const nt = grid[nr + oy]?.[nc + ox];
            if (nt === 0 || nt === 3 || nt === 4) openNeighbors++;
          }
        }

        let score = openNeighbors * 22 + (dx === 0 || dy === 0 ? 14 : 0);
        if (targetPos) {
          const toTargetX = targetPos.x - bot.x;
          const toTargetY = targetPos.y - bot.y;
          const toTargetLen = Math.hypot(toTargetX, toTargetY);
          if (toTargetLen > 1) {
            const dot =
              ((center.x - bot.x) / distFromBot) * (toTargetX / toTargetLen) +
              ((center.y - bot.y) / distFromBot) * (toTargetY / toTargetLen);
            score += dot * 26;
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
    const rSq = radiusPx * radiusPx;

    for (let r = minRow; r <= maxRow; r++) {
      const rowArr = grid[r];
      if (!rowArr) return false;
      for (let c = minCol; c <= maxCol; c++) {
        const tile = rowArr[c];
        if (tile !== 0 && tile !== 3 && tile !== 4) {
          const rx = Math.max(c * TILE_SIZE, Math.min(x, (c + 1) * TILE_SIZE));
          const ry = Math.max(r * TILE_SIZE, Math.min(y, (r + 1) * TILE_SIZE));
          const dx = x - rx;
          const dy = y - ry;
          if (dx * dx + dy * dy < rSq) {
            return false;
          }
        }
      }
    }
    return true;
  }

  private hasSegmentClearance(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    grid: TileType[][]
  ): boolean {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return true;
    const steps = Math.max(1, Math.ceil(dist / 16));
    const inv = 1 / steps;
    for (let i = 1; i <= steps; i++) {
      const t = i * inv;
      if (!this.hasCircleClearance(x1 + dx * t, y1 + dy * t, 19.5, grid)) {
        return false;
      }
    }
    return true;
  }

  private selectCurrentWaypoint(
    bot: BrawlerState,
    agent: BotSteeringAgent,
    req: SteeringRequest,
    grid: TileType[][]
  ): Vec2 | null {
    const path = req.path;
    if (path.length === 0) {
      agent.waypointIndex = 0;
      agent.lastPathRef = null;
      return req.targetPos;
    }

    if (agent.lastPathRef !== path) {
      agent.lastPathRef = path;
      // Start at 0 and only skip forward if within reach or direct unobstructed clearance to next node
      agent.waypointIndex = 0;
      if (path.length > 1) {
        const wp0 = path[0];
        const d0 = Math.hypot(wp0.x - bot.x, wp0.y - bot.y);
        if (
          d0 <= WAYPOINT_REACH_RADIUS_PX &&
          this.hasSegmentClearance(bot.x, bot.y, path[1].x, path[1].y, grid)
        ) {
          agent.waypointIndex = 1;
        }
      }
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
   * Computes subtle local wall/crate repulsion + forward whisker avoidance so bots
   * glide cleanly around corners without bouncing or hugging walls.
   */
  private computeWallAvoidance(
    bot: BrawlerState,
    desiredVx: number,
    desiredVy: number,
    grid: TileType[][],
    out: Vec2
  ): void {
    out.x = 0;
    out.y = 0;
    if (grid.length === 0) return;

    let avoidX = 0;
    let avoidY = 0;

    // 1. Short-range radial push only when brushing right against a solid tile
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
          avoidX += (dx / dist) * strength * 0.95;
          avoidY += (dy / dist) * strength * 0.95;
        }
      }
    }

    // 2. Forward whisker rays (left/right feelers) to smoothly curve around corners
    const speed = Math.hypot(desiredVx, desiredVy);
    if (speed > 1) {
      const heading = Math.atan2(desiredVy, desiredVx);
      const leftAngle = heading - 0.52;
      const rightAngle = heading + 0.52;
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
        const steerAngle = heading + Math.PI * 0.42;
        avoidX += Math.cos(steerAngle) * 0.6;
        avoidY += Math.sin(steerAngle) * 0.6;
      } else if (rightBlocked && !leftBlocked) {
        const steerAngle = heading - Math.PI * 0.42;
        avoidX += Math.cos(steerAngle) * 0.6;
        avoidY += Math.sin(steerAngle) * 0.6;
      }
    }

    const len = Math.hypot(avoidX, avoidY);
    if (len > 1) {
      avoidX /= len;
      avoidY /= len;
    }
    out.x = avoidX;
    out.y = avoidY;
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
