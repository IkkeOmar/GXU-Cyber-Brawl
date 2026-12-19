import type { BotCallout, BrawlerState, MatchState, Vec2 } from '../types';

/**
 * Deterministic randomness, human-like senses and per-bot personality for the bot AI.
 *
 * Everything in this module is driven by an injected {@link RngFn} (the simulation's
 * seeded `rng` when available), never `Math.random`, so a seed + input log replays
 * identically.
 */

export type RngFn = () => number;

/** Seeded mulberry32 — used only as a fallback when the engine exposes no `rng`. */
export function createSeededRng(seed: number): RngFn {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (h * 31 + text.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function sampleRange(rng: RngFn, min: number, max: number): number {
  return min + (max - min) * rng();
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function shortestAngleDelta(from: number, to: number): number {
  return normalizeAngle(to - from);
}

/**
 * Log-normal sample with the given arithmetic mean and standard deviation
 * (Box–Muller on the underlying normal). Used for reaction delays so they are
 * never constant and never symmetric.
 */
export function sampleLogNormal(rng: RngFn, mean: number, sd: number): number {
  const sigmaSq = Math.log(1 + (sd * sd) / (mean * mean));
  const sigma = Math.sqrt(sigmaSq);
  const mu = Math.log(mean) - sigmaSq * 0.5;
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.exp(mu + sigma * z);
}

// ==================== Personality ====================

/** Four personality scalars so teammates do not feel cloned. */
export interface BotPersonality {
  /** 0..1 — how eagerly the bot pushes fights and closes distance. */
  aggression: number;
  /** 0..1 — how much objective score outweighs fighting. */
  objectiveGreed: number;
  /** ~0.8..1.3 — multiplier on the reaction-time distribution. */
  reactionJitter: number;
  /** ~0.6..1.4 — scales callout frequency (inverse of the cooldown). */
  chatterRate: number;
  /** Chance of a mis-read on a fresh target (~1 in 10 fights). */
  mistakeChance: number;
  /** Seconds a last-known enemy position stays actionable (1.5–3 s). */
  memorySec: number;
}

export function derivePersonality(botId: string, rng: RngFn): BotPersonality {
  const a = (hashString(botId) % 1000) / 999;
  const b = (hashString(`${botId}:greed`) % 1000) / 999;
  const c = (hashString(`${botId}:react`) % 1000) / 999;
  const d = (hashString(`${botId}:talk`) % 1000) / 999;
  const e = rng();
  return {
    aggression: clamp(0.12 + 0.76 * (a * 0.7 + e * 0.3), 0, 1),
    objectiveGreed: clamp(0.15 + 0.7 * b, 0, 1),
    reactionJitter: 0.82 + 0.46 * c,
    chatterRate: 0.62 + 0.76 * d,
    mistakeChance: 0.06 + 0.08 * e,
    memorySec: 1.5 + 1.5 * ((a + c) * 0.5),
  };
}

// ==================== Perception ====================

/** Close-range reveal: a concealed brawler this close is always noticed. */
const REVEAL_RADIUS_PX = 72;

export interface PerceivedEnemy {
  id: string;
  /** Live reference while the enemy is currently perceived, otherwise null. */
  ref: BrawlerState | null;
  /** Last known position (frozen while the enemy is out of sight). */
  x: number;
  y: number;
  vx: number;
  vy: number;
  lastSeenTime: number;
  visible: boolean;
  /** Internal pass stamp used to prune stale entries. */
  stamp: number;
}

/**
 * Human-like senses: an enemy is only targetable while it is inside the view range,
 * not concealed (bush / invisibility) and in line of sight. Remembered positions
 * expire after `memorySec`, after which the bot has to search again.
 */
export class PerceptionMemory {
  private readonly entries = new Map<string, PerceivedEnemy>();
  private readonly visible: PerceivedEnemy[] = [];
  private readonly fromPos: Vec2 = { x: 0, y: 0 };
  private readonly toPos: Vec2 = { x: 0, y: 0 };
  private memorySec = 2.2;
  private pass = 0;

  public reset(): void {
    this.entries.clear();
    this.visible.length = 0;
    this.pass = 0;
  }

  public setMemorySec(seconds: number): void {
    this.memorySec = seconds;
  }

  public getVisible(): readonly PerceivedEnemy[] {
    return this.visible;
  }

  public get(id: string): PerceivedEnemy | undefined {
    return this.entries.get(id);
  }

  public isVisible(id: string): boolean {
    const entry = this.entries.get(id);
    return entry !== undefined && entry.visible;
  }

  /**
   * Most recently seen enemy that is currently out of sight but still inside the memory
   * window — where the bot should go looking. Null when nothing is remembered, in which
   * case the bot falls back to its search route.
   */
  public freshestRemembered(now: number): PerceivedEnemy | null {
    let best: PerceivedEnemy | null = null;
    for (const entry of this.entries.values()) {
      if (entry.visible || entry.ref !== null) continue;
      if (now - entry.lastSeenTime > this.memorySec) continue;
      if (best === null || entry.lastSeenTime > best.lastSeenTime) best = entry;
    }
    return best;
  }

  public update(
    match: MatchState,
    bot: BrawlerState,
    now: number,
    viewRangePx: number,
    hasLos: (from: Vec2, to: Vec2) => boolean
  ): void {
    this.visible.length = 0;
    this.pass++;
    const rangeSq = viewRangePx * viewRangePx;

    for (let i = 0; i < match.brawlers.length; i++) {
      const other = match.brawlers[i];
      if (other.team === bot.team) continue;

      let entry = this.entries.get(other.id);
      if (!other.alive || other.downed) {
        if (entry) this.entries.delete(other.id);
        continue;
      }

      const dx = other.x - bot.x;
      const dy = other.y - bot.y;
      const distSq = dx * dx + dy * dy;

      let seen = false;
      if (distSq <= rangeSq) {
        const concealed =
          (other.inBush || other.invisTimer > 0) &&
          (other.revealedTimer ?? 0) <= 0 &&
          other.attackAnimTimer <= 0 &&
          distSq > REVEAL_RADIUS_PX * REVEAL_RADIUS_PX;
        if (!concealed) {
          this.fromPos.x = bot.x;
          this.fromPos.y = bot.y;
          this.toPos.x = other.x;
          this.toPos.y = other.y;
          seen = hasLos(this.fromPos, this.toPos);
        }
      }

      if (seen) {
        if (!entry) {
          entry = {
            id: other.id,
            ref: other,
            x: other.x,
            y: other.y,
            vx: other.vx,
            vy: other.vy,
            lastSeenTime: now,
            visible: true,
            stamp: this.pass,
          };
          this.entries.set(other.id, entry);
        } else {
          entry.ref = other;
          entry.x = other.x;
          entry.y = other.y;
          entry.vx = other.vx;
          entry.vy = other.vy;
          entry.lastSeenTime = now;
          entry.visible = true;
          entry.stamp = this.pass;
        }
        this.visible.push(entry);
      } else if (entry) {
        entry.visible = false;
        entry.ref = null;
        entry.stamp = this.pass;
        if (now - entry.lastSeenTime > this.memorySec) {
          this.entries.delete(other.id);
        }
      }
    }

    // Prune entries for enemies that left the match (e.g. cleared Horde waves).
    for (const [id, entry] of this.entries) {
      if (entry.stamp !== this.pass) {
        this.entries.delete(id);
      }
    }
  }
}

// ==================== Aim ====================

export interface AimModelOptions {
  minErrorDeg: number;
  maxErrorDeg: number;
  minSettleSec: number;
  maxSettleSec: number;
  minOvershoot: number;
  maxOvershoot: number;
  floorDeg: number;
  /** Extra error multiplier for a mis-read (mistake) acquisition. */
  mistakeScale: number;
}

const DEG_TO_RAD = Math.PI / 180;

/**
 * Human-like aim error: the bot starts 4–8° off the true bearing, the error decays
 * over 0.4–0.8 s of tracking, overshoots the target by 15–25 % of the initial error
 * and then settles on a small residual wobble that never reaches exactly zero.
 * Output is additionally slew-rate limited.
 */
export class AimErrorModel {
  private targetId: string | null = null;
  private startError = 0;
  private settleSec = 0.6;
  private omega = 0;
  private decay = 0;
  private trackTime = 0;
  private residualSign = 1;
  private residualPhase = 0;
  private floorRad = 0.014;
  private currentAngle = 0;
  private primed = false;

  public reset(angle: number): void {
    this.targetId = null;
    this.startError = 0;
    this.trackTime = 0;
    this.currentAngle = angle;
    this.primed = true;
  }

  public getTargetId(): string | null {
    return this.targetId;
  }

  public clearTarget(): void {
    this.targetId = null;
    this.startError = 0;
    this.trackTime = 0;
  }

  /** Draws a fresh error profile for a newly acquired target. */
  public beginTarget(targetId: string, rng: RngFn, opts: AimModelOptions): void {
    this.targetId = targetId;
    const magnitudeDeg = sampleRange(rng, opts.minErrorDeg, opts.maxErrorDeg);
    const sign = rng() < 0.5 ? -1 : 1;
    this.startError = magnitudeDeg * DEG_TO_RAD * sign * opts.mistakeScale;
    this.settleSec = sampleRange(rng, opts.minSettleSec, opts.maxSettleSec);
    const overshoot = sampleRange(rng, opts.minOvershoot, opts.maxOvershoot);
    // Damped oscillation: first zero crossing at settleSec, first overshoot peak at 2 * settleSec.
    this.omega = Math.PI / (2 * this.settleSec);
    this.decay = -Math.log(overshoot) / (2 * this.settleSec);
    this.trackTime = 0;
    this.residualSign = rng() < 0.5 ? -1 : 1;
    this.residualPhase = rng() * Math.PI * 2;
    this.floorRad = opts.floorDeg * DEG_TO_RAD;
  }

  public advance(dt: number): void {
    this.trackTime += dt;
    this.residualPhase += dt * 2.3;
  }

  /** Current angular error (radians) applied on top of the ideal bearing. */
  public errorRad(): number {
    if (!this.primed) return 0;
    const damped =
      this.startError * Math.exp(-this.decay * this.trackTime) * Math.cos(this.omega * this.trackTime);
    // Residual wobble stays inside 44 %..100 % of the floor, so the error never reaches zero.
    const residual = this.floorRad * this.residualSign * (0.72 + 0.28 * Math.sin(this.residualPhase));
    return damped + residual;
  }

  /** Slews the applied aim toward `desired + error` at no more than `maxSlewRadPerSec`. */
  public apply(desiredAngle: number, maxSlewRadPerSec: number, dt: number): number {
    if (!this.primed) {
      this.currentAngle = desiredAngle;
      this.primed = true;
      return desiredAngle;
    }
    const target = desiredAngle + this.errorRad();
    const delta = shortestAngleDelta(this.currentAngle, target);
    const maxStep = maxSlewRadPerSec * dt;
    const step = clamp(delta, -maxStep, maxStep);
    this.currentAngle = normalizeAngle(this.currentAngle + step);
    return this.currentAngle;
  }
}

// ==================== Callouts ====================

const MAX_PENDING_CALLOUTS = 24;

/**
 * Teammate comms: a shuffle bag per callout kind (so lines never repeat back to back)
 * behind an 8–15 s cooldown. Only called for things the bot actually perceived.
 */
export class CalloutBag {
  private cooldown = 0;
  private counter = 0;
  private readonly bags = new Map<string, number[]>();

  public reset(): void {
    this.cooldown = 0;
    this.counter = 0;
    this.bags.clear();
  }

  public tick(dt: number): void {
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
  }

  public canEmit(): boolean {
    return this.cooldown <= 0;
  }

  public tryEmit(
    match: MatchState,
    bot: BrawlerState,
    kind: BotCallout['kind'],
    lines: readonly string[],
    rng: RngFn,
    chatterRate: number,
    x: number,
    y: number
  ): boolean {
    if (this.cooldown > 0 || lines.length === 0) return false;
    if (match.pendingCallouts.length >= MAX_PENDING_CALLOUTS) return false;

    const index = this.draw(kind, lines.length, rng);
    const callout: BotCallout = {
      id: `${bot.id}_c${this.counter++}`,
      brawlerId: bot.id,
      brawlerName: bot.name,
      team: bot.team,
      kind,
      text: lines[index],
      x,
      y,
      timestamp: match.elapsed,
    };
    match.pendingCallouts.push(callout);
    this.cooldown = sampleRange(rng, 8, 15) / Math.max(0.5, chatterRate);
    return true;
  }

  private draw(kind: string, count: number, rng: RngFn): number {
    let bag = this.bags.get(kind);
    if (!bag || bag.length === 0) {
      bag = [];
      for (let i = 0; i < count; i++) bag.push(i);
      // Fisher–Yates shuffle from the deterministic stream
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = bag[i];
        bag[i] = bag[j];
        bag[j] = tmp;
      }
      this.bags.set(kind, bag);
    }
    return bag.pop() ?? 0;
  }
}
