declare module 'yuka' {
  export class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
    set(x: number, y: number, z: number): this;
    copy(v: Vector3): this;
    clone(): Vector3;
    add(v: Vector3): this;
    addScalar(s: number): this;
    addVectors(a: Vector3, b: Vector3): this;
    sub(v: Vector3): this;
    subScalar(s: number): this;
    subVectors(a: Vector3, b: Vector3): this;
    multiply(v: Vector3): this;
    multiplyScalar(s: number): this;
    multiplyVectors(a: Vector3, b: Vector3): this;
    divide(v: Vector3): this;
    divideScalar(s: number): this;
    divideVectors(a: Vector3, b: Vector3): this;
    clamp(min: Vector3, max: Vector3): this;
    dot(v: Vector3): number;
    cross(v: Vector3): this;
    crossVectors(a: Vector3, b: Vector3): this;
    angleTo(v: Vector3): number;
    length(): number;
    squaredLength(): number;
    manhattanLength(): number;
    distanceTo(v: Vector3): number;
    squaredDistanceTo(v: Vector3): number;
    manhattanDistanceTo(v: Vector3): number;
    normalize(): this;
    equals(v: Vector3): boolean;
    fromArray(array: number[], offset?: number): this;
    toArray(array?: number[], offset?: number): number[];
  }

  export class GameEntity {
    name: string;
    active: boolean;
    children: GameEntity[];
    parent: GameEntity | null;
    neighbors: GameEntity[];
    neighborhoodRadius: number;
    updateNeighborhood: boolean;
    position: Vector3;
    scale: Vector3;
    forward: Vector3;
    up: Vector3;
    boundingRadius: number;
    maxTurnRate: number;
    canActivateTrigger: boolean;
    manager: EntityManager | null;
    constructor();
    start(): this;
    update(delta: number): this;
    add(entity: GameEntity): this;
    remove(entity: GameEntity): this;
    getDirection(result: Vector3): Vector3;
    lookAt(target: Vector3): this;
    getWorldDirection(result: Vector3): Vector3;
    getWorldPosition(result: Vector3): Vector3;
  }

  export class MovingEntity extends GameEntity {
    velocity: Vector3;
    maxSpeed: number;
    updateOrientation: boolean;
    constructor();
    update(delta: number): this;
    getSpeed(): number;
    getSpeedSquared(): number;
  }

  export class Smoother {
    count: number;
    constructor(count?: number);
    calculate(value: Vector3, average: Vector3): Vector3;
  }

  export class SteeringBehavior {
    active: boolean;
    weight: number;
    constructor();
    calculate(vehicle: Vehicle, force: Vector3, delta: number): Vector3;
  }

  export class SteeringManager {
    vehicle: Vehicle;
    readonly behaviors: SteeringBehavior[];
    constructor(vehicle: Vehicle);
    add(behavior: SteeringBehavior): this;
    remove(behavior: SteeringBehavior): this;
    clear(): this;
    calculate(delta: number, result: Vector3): Vector3;
  }

  export class Vehicle extends MovingEntity {
    mass: number;
    maxForce: number;
    steering: SteeringManager;
    smoother: Smoother | null;
    constructor();
    update(delta: number): this;
  }

  export class SeekBehavior extends SteeringBehavior {
    target: Vector3;
    constructor(target?: Vector3);
  }

  export class ArriveBehavior extends SteeringBehavior {
    target: Vector3;
    deceleration: number;
    tolerance: number;
    constructor(target?: Vector3, deceleration?: number, tolerance?: number);
  }

  export class FleeBehavior extends SteeringBehavior {
    target: Vector3;
    panicDistance: number;
    constructor(target?: Vector3, panicDistance?: number);
  }

  export class PursuitBehavior extends SteeringBehavior {
    evader: MovingEntity;
    predictionFactor: number;
    constructor(evader: MovingEntity, predictionFactor?: number);
  }

  export class EvadeBehavior extends SteeringBehavior {
    pursuer: MovingEntity;
    panicDistance: number;
    predictionFactor: number;
    constructor(pursuer: MovingEntity, panicDistance?: number, predictionFactor?: number);
  }

  export class SeparationBehavior extends SteeringBehavior {
    constructor();
  }

  export class ObstacleAvoidanceBehavior extends SteeringBehavior {
    obstacles: GameEntity[];
    dBoxMinLength: number;
    brakingWeight: number;
    constructor(obstacles?: GameEntity[]);
  }

  export class WanderBehavior extends SteeringBehavior {
    radius: number;
    distance: number;
    jitter: number;
    constructor(radius?: number, distance?: number, jitter?: number);
  }

  export class Path {
    loop: boolean;
    constructor();
    add(waypoint: Vector3): this;
    clear(): this;
    current(): Vector3;
    finished(): boolean;
    advance(): this;
  }

  export class FollowPathBehavior extends SteeringBehavior {
    path: Path;
    nextWaypointDistance: number;
    constructor(path?: Path, nextWaypointDistance?: number);
  }

  export class EntityManager {
    entities: GameEntity[];
    constructor();
    add(entity: GameEntity): this;
    remove(entity: GameEntity): this;
    clear(): this;
    getEntityByName(name: string): GameEntity | null;
    update(delta: number): this;
    updateEntity(entity: GameEntity, delta: number): this;
    updateNeighborhood(entity: GameEntity): this;
  }

  export class Time {
    constructor();
    update(): this;
    reset(): this;
    getDelta(): number;
    getElapsed(): number;
    setTimescale(timescale: number): this;
    getTimescale(): number;
  }
}
