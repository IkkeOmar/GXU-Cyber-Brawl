import { Application, Assets, Container, Texture } from 'pixi.js';
import { CLASS_ORDER } from '../data/classes';
import { MAP_ORDER, MAPS, TILE_SIZE, WORLD_HEIGHT, WORLD_WIDTH } from '../data/maps';
import type {
  ClassId,
  InputState,
  MapId,
  SimulationEvent,
  SimulationSnapshot,
  TeamId,
  TileType,
  Vec2,
} from '../types';
import { AimIndicator } from './AimIndicator';
import { DebugOverlay, type PoolCountsInput } from './DebugOverlay';
import { EntityLayer, type SpriteTextureMap } from './EntityLayer';
import { TileLayer, type TileTextureSet } from './TileLayer';
import { VfxLayer } from './VfxLayer';

const TARGET_VISIBLE_TILES_W = 19;
const TARGET_VISIBLE_TILES_H = 12;

interface TileAssetEntry {
  floor: string;
  wall: string;
  crate: string;
  bush: string;
  core: string;
}

interface AssetManifest {
  sprites?: Partial<Record<ClassId, { path: string }>>;
  tiles?: Partial<Record<MapId, TileAssetEntry>> & {
    shared?: { energy_core: string };
  };
}

const DEFAULT_SPRITE_PATHS: Record<ClassId, string> = {
  brawler: '/assets/sprites/brawler.png',
  mech: '/assets/sprites/mech.png',
  medic: '/assets/sprites/medic.png',
  assassin: '/assets/sprites/assassin.png',
  hunter: '/assets/sprites/hunter.png',
  hazard: '/assets/sprites/hazard.png',
  jester: '/assets/sprites/jester.png',
  glitcher: '/assets/sprites/glitcher.png',
};

function defaultTilePathsFor(mapId: MapId): TileAssetEntry {
  return {
    floor: `/assets/tiles/${mapId}_floor.png`,
    wall: `/assets/tiles/${mapId}_wall.png`,
    crate: `/assets/tiles/${mapId}_crate.png`,
    bush: `/assets/tiles/${mapId}_bush.png`,
    core: `/assets/tiles/${mapId}_core.png`,
  };
}

const DEFAULT_ENERGY_CORE_PATH = '/assets/tiles/energy_core.png';

function createEmptyTileTextureSet(): TileTextureSet {
  return {
    floor: null,
    wall: null,
    crate: null,
    bush: null,
    corePedestal: null,
    energyCore: null,
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class GameRenderer {
  public readonly app = new Application();
  public readonly worldContainer = new Container();
  public readonly ySortLayer = new Container();

  public readonly tileLayer: TileLayer;
  public readonly entityLayer: EntityLayer;
  public readonly aimIndicator: AimIndicator;
  public readonly vfxLayer: VfxLayer;
  public readonly debugOverlay: DebugOverlay;

  private hostElement: HTMLElement | null = null;
  private initialized = false;
  private destroyed = false;
  private _assetsLoaded = false;
  private assetLoadPromise: Promise<void> | null = null;

  private spriteTextures: SpriteTextureMap = {};
  private tileTexturesByMap: Record<MapId, TileTextureSet> = {
    cavern: createEmptyTileTextureSet(),
    void: createEmptyTileTextureSet(),
    foundry: createEmptyTileTextureSet(),
    nexus: createEmptyTileTextureSet(),
  };

  private activeMapId: MapId = 'cavern';
  private viewWidth = 1280;
  private viewHeight = 720;
  private zoom = 1;
  /** Base camera zoom from the viewport size; the scope multiplies it. */
  private baseZoom = 1;

  // Camera world position (center of viewport in world coordinates)
  private camX = WORLD_WIDTH * 0.5;
  private camY = WORLD_HEIGHT * 0.5;
  private cameraInitialized = false;

  // Unshaken screen-space origin of world (0,0) for accurate screenToWorld()
  private worldBaseX = 0;
  private worldBaseY = 0;

  // Trauma-based screen shake
  private trauma = 0;
  private lastRenderMs = 0;
  private animElapsed = 0;

  private readonly handleViewportResize = (): void => {
    this.resize();
  };

  constructor() {
    this.worldContainer.label = 'WorldContainer';
    this.ySortLayer.label = 'YSortLayer';
    this.ySortLayer.sortableChildren = true;

    this.tileLayer = new TileLayer(this.ySortLayer);
    this.entityLayer = new EntityLayer(this.ySortLayer);
    this.aimIndicator = new AimIndicator();
    this.vfxLayer = new VfxLayer();
    this.debugOverlay = new DebugOverlay();
  }

  public get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  public get isReady(): boolean {
    return this.initialized;
  }

  public get assetsLoaded(): boolean {
    return this._assetsLoaded;
  }

  public get debugVisible(): boolean {
    return this.debugOverlay.visible;
  }

  public async init(container: HTMLElement): Promise<void> {
    if (this.initialized) return;
    this.hostElement = container;

    await this.app.init({
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
      background: '#070b12',
      resizeTo: container,
      preference: 'webgl',
      powerPreference: 'high-performance',
    });

    if (this.destroyed) {
      this.app.destroy(true);
      return;
    }

    if (!this.app.canvas.parentElement) {
      container.appendChild(this.app.canvas);
    }

    // Build ordered 2.5D scene graph
    const groundLayer = new Container();
    groundLayer.label = 'GroundCompositeLayer';
    groundLayer.addChild(
      this.tileLayer.floorContainer,
      this.tileLayer.groundFxContainer,
      this.aimIndicator.container,
      this.vfxLayer.groundContainer,
      this.entityLayer.groundFxContainer
    );

    this.worldContainer.addChild(
      groundLayer,
      this.ySortLayer,
      this.vfxLayer.additiveContainer,
      this.entityLayer.overheadContainer,
      this.vfxLayer.popupContainer,
      this.debugOverlay.worldContainer
    );

    this.app.stage.addChild(this.worldContainer, this.debugOverlay.screenContainer);

    this.initialized = true;
    this.lastRenderMs = performance.now();

    window.addEventListener('resize', this.handleViewportResize);
    window.visualViewport?.addEventListener('resize', this.handleViewportResize);
    this.resize();

    // Begin preloading all textures from /assets/manifest.json right away
    this.assetLoadPromise = this.loadAssetsFromManifest();
    await this.assetLoadPromise;
  }

  public async ensureAssetsLoaded(): Promise<void> {
    if (this._assetsLoaded) return;
    if (!this.assetLoadPromise) {
      this.assetLoadPromise = this.loadAssetsFromManifest();
    }
    await this.assetLoadPromise;
  }

  private async loadAssetsFromManifest(): Promise<void> {
    let manifest: AssetManifest | null = null;
    try {
      const res = await fetch('/assets/manifest.json');
      if (res.ok) {
        manifest = (await res.json()) as AssetManifest;
      }
    } catch {
      manifest = null;
    }

    const spriteUrls: Record<ClassId, string> = { ...DEFAULT_SPRITE_PATHS };
    if (manifest?.sprites) {
      for (const id of CLASS_ORDER) {
        const entry = manifest.sprites[id];
        if (entry?.path) spriteUrls[id] = entry.path;
      }
    }

    const tileUrls = {} as Record<MapId, TileAssetEntry>;
    const allTilePaths: string[] = [];
    for (const mapKey of MAP_ORDER) {
      const merged = {
        ...defaultTilePathsFor(mapKey),
        ...(manifest?.tiles?.[mapKey] ?? {}),
      };
      tileUrls[mapKey] = merged;
      allTilePaths.push(merged.floor, merged.wall, merged.crate, merged.bush, merged.core);
    }
    const energyCorePath = manifest?.tiles?.shared?.energy_core ?? DEFAULT_ENERGY_CORE_PATH;

    const allPaths = Array.from(
      new Set<string>([...Object.values(spriteUrls), ...allTilePaths, energyCorePath])
    );

    // Load gracefully so a single failure never aborts the rest of the atlas
    const loadedMap = new Map<string, Texture>();
    await Promise.allSettled(
      allPaths.map(async (path) => {
        const tex = await Assets.load<Texture>(path);
        if (tex) loadedMap.set(path, tex);
      })
    );

    if (this.destroyed) return;

    for (const id of CLASS_ORDER) {
      const tex = loadedMap.get(spriteUrls[id]);
      if (tex) this.spriteTextures[id] = tex;
    }

    const energyCoreTex = loadedMap.get(energyCorePath) ?? null;
    for (const mapKey of MAP_ORDER) {
      const paths = tileUrls[mapKey];
      this.tileTexturesByMap[mapKey] = {
        floor: loadedMap.get(paths.floor) ?? null,
        wall: loadedMap.get(paths.wall) ?? null,
        crate: loadedMap.get(paths.crate) ?? null,
        bush: loadedMap.get(paths.bush) ?? null,
        corePedestal: loadedMap.get(paths.core) ?? null,
        energyCore: energyCoreTex,
      };
    }

    this.entityLayer.setTextures(this.spriteTextures);
    this.tileLayer.setTextures(this.tileTexturesByMap[this.activeMapId]);
    this._assetsLoaded = true;
  }

  public setMap(mapId: MapId, grid?: TileType[][]): void {
    this.activeMapId = mapId;
    if (this.initialized) {
      this.app.renderer.background.color = MAPS[mapId].theme.ambientHex;
    }
    this.tileLayer.setTextures(this.tileTexturesByMap[mapId]);
    this.tileLayer.configureMap(mapId, grid);
    this.vfxLayer.clear();
    this.cameraInitialized = false;

    // If assets are still loading when match begins, apply as soon as ready
    if (!this._assetsLoaded) {
      void this.ensureAssetsLoaded().then(() => {
        if (!this.destroyed && this.activeMapId === mapId) {
          this.tileLayer.setTextures(this.tileTexturesByMap[mapId]);
        }
      });
    }
  }

  public pushEvents(events: SimulationEvent[]): void {
    if (!events || events.length === 0) return;
    this.vfxLayer.pushEvents(events);

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      switch (ev.type) {
        case 'bomb':
          this.addTrauma(0.36);
          break;
        case 'super':
          this.addTrauma(0.28);
          break;
        case 'kill':
          this.addTrauma(0.3);
          break;
        case 'crateBreak':
          this.addTrauma(0.16);
          break;
        case 'flash':
          this.addTrauma(0.12);
          break;
        case 'hit':
          this.addTrauma(0.08);
          break;
        default:
          break;
      }
    }
  }

  public addTrauma(amount: number): void {
    this.trauma = clamp(this.trauma + amount, 0, 1);
  }

  public toggleDebug(): boolean {
    return this.debugOverlay.toggle();
  }

  public setDebugVisible(visible: boolean): void {
    this.debugOverlay.setVisible(visible);
  }

  public resetCamera(x = WORLD_WIDTH * 0.5, y = WORLD_HEIGHT * 0.5): void {
    this.camX = x;
    this.camY = y;
    this.cameraInitialized = true;
    this.trauma = 0;
  }

  public resize(): void {
    if (!this.initialized || this.destroyed) return;
    if (this.app.renderer) {
      const dpr = window.devicePixelRatio || 1;
      if (this.app.renderer.resolution !== dpr) {
        this.app.renderer.resolution = dpr;
      }
      this.app.resize();
    }
    if (this.hostElement) {
      const w = this.hostElement.clientWidth || window.innerWidth;
      const h = this.hostElement.clientHeight || window.innerHeight;
      this.viewWidth = Math.max(1, w);
      this.viewHeight = Math.max(1, h);
    } else {
      this.viewWidth = Math.max(1, this.app.screen.width);
      this.viewHeight = Math.max(1, this.app.screen.height);
    }

    // Anti-Zoom-Cheat Fixed FOV: never reveal more than 19x12 tiles regardless of browser zoom or window size
    const minZoomW = this.viewWidth / (TARGET_VISIBLE_TILES_W * TILE_SIZE);
    const minZoomH = this.viewHeight / (TARGET_VISIBLE_TILES_H * TILE_SIZE);
    this.baseZoom = Math.max(minZoomW, minZoomH);
    this.zoom = this.baseZoom;
    this.worldContainer.scale.set(this.zoom, this.zoom);
  }

  /** Converts canvas-relative CSS coordinates (sx, sy) into arena world coordinates. */
  public screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: (sx - this.worldBaseX) / this.zoom,
      y: (sy - this.worldBaseY) / this.zoom,
    };
  }

  public render(
    snapshot: SimulationSnapshot,
    alpha: number,
    input?: InputState,
    dtSec?: number,
    poolCounts?: PoolCountsInput,
    crateHp?: number[][]
  ): void {
    if (!this.initialized || this.destroyed) return;

    const now = performance.now();
    const dt =
      dtSec !== undefined
        ? Math.max(0.0001, Math.min(0.1, dtSec))
        : Math.max(0.0001, Math.min(0.1, (now - this.lastRenderMs) / 1000));
    this.lastRenderMs = now;
    this.animElapsed += dt;

    const clampedAlpha = clamp(alpha, 0, 1);
    const player = snapshot.player;
    const viewerTeam: TeamId = player?.team ?? 'blue';

    // Sync screenShake from simulation state if provided
    if (snapshot.screenShake > 0) {
      this.trauma = Math.max(this.trauma, clamp(snapshot.screenShake, 0, 1));
    }

    // Update camera position & trauma shake
    this.updateCamera(snapshot, clampedAlpha, dt);

    // Update all rendering layers
    const liveCrateHp = crateHp ?? (snapshot as { crateHp?: number[][] }).crateHp;
    this.tileLayer.update(
      snapshot.grid,
      snapshot.brawlers,
      snapshot.cores,
      viewerTeam,
      this.animElapsed,
      dt,
      (x, y) => this.vfxLayer.spawnCrateBreak(x, y),
      snapshot.crateRespawns,
      liveCrateHp
    );

    this.aimIndicator.update(player, clampedAlpha, input, snapshot.grid, this.animElapsed);

    this.entityLayer.update(snapshot.brawlers, clampedAlpha, viewerTeam, this.animElapsed, dt);

    this.vfxLayer.update(
      snapshot.zones,
      snapshot.projectiles,
      snapshot.particles,
      snapshot.popups,
      clampedAlpha,
      this.animElapsed,
      dt,
      snapshot.brawlers,
      viewerTeam,
      player?.classId ?? 'brawler'
    );

    this.debugOverlay.update(snapshot, clampedAlpha, dt, poolCounts);
  }

  private updateCamera(snapshot: SimulationSnapshot, alpha: number, dt: number): void {
    // Cyber Scope: the Sniper's gadget zooms the camera out for 5s so you
    // can see further and shoot through walls.
    const scopingPlayer = snapshot.player;
    const scoped =
      scopingPlayer !== null &&
      scopingPlayer.gadgetId === 'hunter_scope' &&
      scopingPlayer.gadget.active;
    const targetZoom = this.baseZoom * (scoped ? 0.82 : 1);
    if (Math.abs(targetZoom - this.zoom) > 0.0001) {
      this.zoom += (targetZoom - this.zoom) * (1 - Math.exp(-8 * dt));
      this.worldContainer.scale.set(this.zoom, this.zoom);
    }

    const player = snapshot.player;

    let targetX = WORLD_WIDTH * 0.5;
    let targetY = WORLD_HEIGHT * 0.5;

    if (player) {
      if (player.alive) {
        const jumpSq = (player.x - player.prevX) ** 2 + (player.y - player.prevY) ** 2;
        if (jumpSq < 240 * 240) {
          targetX = lerp(player.prevX, player.x, alpha);
          targetY = lerp(player.prevY, player.y, alpha);
        } else {
          targetX = player.x;
          targetY = player.y;
        }
      } else {
        targetX = this.camX;
        targetY = this.camY;
      }
    }

    if (!this.cameraInitialized) {
      this.camX = targetX;
      this.camY = targetY;
      this.cameraInitialized = true;
    } else {
      const smooth = 1 - Math.exp(-9.5 * dt);
      this.camX = lerp(this.camX, targetX, smooth);
      this.camY = lerp(this.camY, targetY, smooth);
    }

    // Clamp camera to world bounds (center axis if viewport > scaled world)
    const halfViewW = this.viewWidth / (2 * this.zoom);
    const halfViewH = this.viewHeight / (2 * this.zoom);

    const clampedCamX =
      halfViewW * 2 >= WORLD_WIDTH
        ? WORLD_WIDTH * 0.5
        : clamp(this.camX, halfViewW, WORLD_WIDTH - halfViewW);

    const clampedCamY =
      halfViewH * 2 >= WORLD_HEIGHT
        ? WORLD_HEIGHT * 0.5
        : clamp(this.camY, halfViewH, WORLD_HEIGHT - halfViewH);

    this.camX = clampedCamX;
    this.camY = clampedCamY;

    // Unshaken screen-space origin of world (0,0)
    this.worldBaseX = this.viewWidth * 0.5 - clampedCamX * this.zoom;
    this.worldBaseY = this.viewHeight * 0.5 - clampedCamY * this.zoom;

    // Trauma-based screen shake (shake = trauma^2)
    this.trauma = Math.max(0, this.trauma - dt * 1.9);
    const shake = this.trauma * this.trauma;
    const shakeX = shake > 0.0005 ? Math.sin(this.animElapsed * 57) * 16 * shake : 0;
    const shakeY = shake > 0.0005 ? Math.cos(this.animElapsed * 49) * 16 * shake : 0;

    this.worldContainer.position.set(this.worldBaseX + shakeX, this.worldBaseY + shakeY);
    this.worldContainer.rotation = 0;
  }

  public destroy(): void {
    this.destroyed = true;
    window.removeEventListener('resize', this.handleViewportResize);
    window.visualViewport?.removeEventListener('resize', this.handleViewportResize);
    this.tileLayer.destroy();
    this.entityLayer.destroy();
    this.aimIndicator.destroy();
    this.vfxLayer.destroy();
    this.debugOverlay.destroy();
    if (this.initialized) {
      this.app.destroy(true, { children: true });
      this.initialized = false;
    }
  }
}
