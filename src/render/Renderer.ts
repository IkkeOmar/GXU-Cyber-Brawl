import { Application, Assets, Container, Rectangle, Sprite, Texture } from 'pixi.js';
import { CLASS_ORDER } from '../data/classes';
import { MAP_ORDER, MAPS, TILE_SIZE, WORLD_HEIGHT, WORLD_WIDTH } from '../data/maps';
import type {
  ClassId,
  GameMode,
  GraphicsQuality,
  InputState,
  MapId,
  SettingsState,
  SimulationEvent,
  SimulationSnapshot,
  SupplyDropState,
  TeamId,
  TileType,
  Vec2,
} from '../types';
import { AimIndicator } from './AimIndicator';
import { DebugOverlay, type PoolCountsInput } from './DebugOverlay';
import { EntityLayer, type SpriteAnimationMap, type SpriteTextureMap } from './EntityLayer';
import { OutbreakLayer } from './OutbreakLayer';
import { TileLayer, type TileTextureSet } from './TileLayer';
import { VfxLayer } from './VfxLayer';

const TARGET_VISIBLE_TILES_W = 19;
const TARGET_VISIBLE_TILES_H = 12;
const DEFAULT_INTRO_SEC = 3.2;
const FLASH_SEC = 0.07;
const FLASH_MAX_ALPHA = 0.18;
const KILL_ZOOM_PUNCH = 0.03;

interface TileAssetEntry {
  floor: string;
  wall: string;
  crate: string;
  bush: string;
  core: string;
}

interface AssetManifest {
  sprites?: Partial<Record<ClassId, { path: string }>>;
  spriteSheets?: Partial<
    Record<ClassId, { path: string; frameWidth?: number; frameHeight?: number }>
  >;
  tiles?: Partial<Record<MapId, TileAssetEntry>> & {
    shared?: { energy_core: string };
  };
}

function normalizeAssetUrl(url: string): string {
  if (url.startsWith('/assets/')) {
    return `.${url}`;
  }
  return url;
}

const DEFAULT_SPRITE_PATHS: Record<ClassId, string> = {
  brawler: './assets/sprites/brawler.png',
  mech: './assets/sprites/mech.png',
  medic: './assets/sprites/medic.png',
  assassin: './assets/sprites/assassin.png',
  hunter: './assets/sprites/hunter.png',
  hazard: './assets/sprites/hazard.png',
  jester: './assets/sprites/jester.png',
  glitcher: './assets/sprites/glitcher.png',
};

const DEFAULT_SHEET_PATHS: Record<ClassId, string> = {
  brawler: './assets/sprites/brawler_sheet.png',
  mech: './assets/sprites/mech_sheet.png',
  medic: './assets/sprites/medic_sheet.png',
  assassin: './assets/sprites/assassin_sheet.png',
  hunter: './assets/sprites/hunter_sheet.png',
  hazard: './assets/sprites/hazard_sheet.png',
  jester: './assets/sprites/jester_sheet.png',
  glitcher: './assets/sprites/glitcher_sheet.png',
};

function defaultTilePathsFor(mapId: MapId): TileAssetEntry {
  return {
    floor: `./assets/tiles/${mapId}_floor.png`,
    wall: `./assets/tiles/${mapId}_wall.png`,
    crate: `./assets/tiles/${mapId}_crate.png`,
    bush: `./assets/tiles/${mapId}_bush.png`,
    core: `./assets/tiles/${mapId}_core.png`,
  };
}

const DEFAULT_ENERGY_CORE_PATH = './assets/tiles/energy_core.png';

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

/** Pre-bake a tiny 64x64 exponential radial glow texture (zero runtime PixiJS filters). */
function createRadialGlowTexture(): Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.58)');
    grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.16)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}

/** Pre-bake a tiny 64x32 soft elliptical contact shadow texture. */
function createContactShadowTexture(): Texture {
  const w = 64;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, 0.5);
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, w * 0.48);
    grad.addColorStop(0.0, 'rgba(3, 6, 12, 0.88)');
    grad.addColorStop(0.55, 'rgba(3, 6, 12, 0.52)');
    grad.addColorStop(1.0, 'rgba(3, 6, 12, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  return Texture.from(canvas);
}

/** Pre-bake a subtle 128x128 radial screen vignette texture. */
function createVignetteTexture(): Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, half * 0.52, half, half, half * 1.04);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.62)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}

function detectInitialQuality(): GraphicsQuality {
  if (typeof window === 'undefined') return 'balanced';
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
    const lowRam = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
    if (lowCores && lowRam) return 'low';
    if (lowCores || lowRam || window.innerWidth <= 860) return 'balanced';
    return 'high';
  } catch {
    return 'balanced';
  }
}

export class GameRenderer {
  public readonly app = new Application();
  public readonly worldContainer = new Container();
  public readonly ySortLayer = new Container();

  public readonly tileLayer: TileLayer;
  public readonly entityLayer: EntityLayer;
  public readonly aimIndicator: AimIndicator;
  public readonly vfxLayer: VfxLayer;
  public readonly outbreakLayer: OutbreakLayer;
  public readonly debugOverlay: DebugOverlay;

  private hostElement: HTMLElement | null = null;
  private initialized = false;
  private destroyed = false;
  private _assetsLoaded = false;
  private assetLoadPromise: Promise<void> | null = null;

  private radialGlowTex: Texture | null = null;
  private contactShadowTex: Texture | null = null;
  private vignetteTex: Texture | null = null;
  private vignetteSprite: Sprite | null = null;
  private screenFlashSprite: Sprite | null = null;

  // Ceremony: intro flyover, visual-only time scale, kill zoom punch, screen flash
  private _introActive = false;
  private introT = 1;
  private introDuration = DEFAULT_INTRO_SEC;
  private _timeScale = 1;
  private zoomPunch = 0;
  private flashPeak = 0;
  private flashT = 0;

  private manifestTileUrls: Record<MapId, TileAssetEntry> = {
    cavern: defaultTilePathsFor('cavern'),
    void: defaultTilePathsFor('void'),
    foundry: defaultTilePathsFor('foundry'),
    nexus: defaultTilePathsFor('nexus'),
  };
  private energyCoreUrl = DEFAULT_ENERGY_CORE_PATH;
  private energyCoreTex: Texture | null = null;
  private loadedTileMapId: MapId | null = null;
  private tileLoadGeneration = 0;

  private spriteTextures: SpriteTextureMap = {};
  private spriteAnimTextures: SpriteAnimationMap = {};
  private slicedFrameTextures: Texture[] = [];
  private tileTexturesByMap: Record<MapId, TileTextureSet> = {
    cavern: createEmptyTileTextureSet(),
    void: createEmptyTileTextureSet(),
    foundry: createEmptyTileTextureSet(),
    nexus: createEmptyTileTextureSet(),
  };

  private activeMapId: MapId = 'cavern';
  private activeMode: GameMode = 'core_grab';
  private graphicsQuality: GraphicsQuality = detectInitialQuality();
  private screenShakeScale = 1.0;

  private viewWidth = 1280;
  private viewHeight = 720;
  private zoom = 1;
  private baseZoom = 1;

  // Camera world position & subtle aim-lead
  private camX = WORLD_WIDTH * 0.5;
  private camY = WORLD_HEIGHT * 0.5;
  private camLeadX = 0;
  private camLeadY = 0;
  private cameraInitialized = false;

  // Unshaken screen-space origin of world (0,0) for accurate screenToWorld()
  private worldBaseX = 0;
  private worldBaseY = 0;

  // Trauma + directional recoil screen shake
  private trauma = 0;
  private dirShakeX = 0;
  private dirShakeY = 0;
  private lastRenderMs = 0;
  private animElapsed = 0;

  private readonly emitLightPool = (
    x: number,
    y: number,
    radius: number,
    color: number,
    alpha: number
  ): void => {
    this.tileLayer.addLightPool(x, y, radius, color, alpha);
  };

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
    this.outbreakLayer = new OutbreakLayer();
    this.debugOverlay = new DebugOverlay();
  }

  /** Camera flyover + wide establishing shot. Screen mapping and aim stay valid while it plays. */
  public startIntro(opts?: { durationSec?: number }): void {
    const d = opts?.durationSec;
    this.introDuration =
      typeof d === 'number' && Number.isFinite(d) && d > 0 ? clamp(d, 0.5, 12) : DEFAULT_INTRO_SEC;
    this.introT = 0;
    this._introActive = true;
    this.camLeadX = 0;
    this.camLeadY = 0;
  }

  public get introActive(): boolean {
    return this._introActive;
  }

  public skipIntro(): void {
    this._introActive = false;
    this.introT = 1;
  }

  /** Visual-only slow-motion factor (1 = normal). Never touches the simulation clock. */
  public setTimeScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this._timeScale = clamp(scale, 0.05, 2);
  }

  public get timeScale(): number {
    return this._timeScale;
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

  public get quality(): GraphicsQuality {
    return this.graphicsQuality;
  }

  private computeTargetResolution(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (this.graphicsQuality === 'low') return 1;
    if (this.graphicsQuality === 'balanced') return Math.min(dpr, 1.5);
    return Math.min(dpr, 2);
  }

  public applySettings(settings: Partial<SettingsState>): void {
    let resolutionChanged = false;
    if (
      settings.graphicsQuality === 'low' ||
      settings.graphicsQuality === 'balanced' ||
      settings.graphicsQuality === 'high'
    ) {
      if (this.graphicsQuality !== settings.graphicsQuality) {
        this.graphicsQuality = settings.graphicsQuality;
        resolutionChanged = true;
      }
      this.tileLayer.setQuality(this.graphicsQuality);
      this.entityLayer.setQuality(this.graphicsQuality);
      this.vfxLayer.setQuality(this.graphicsQuality);
      this.debugOverlay.setQuality(this.graphicsQuality);
      if (this.vignetteSprite) {
        this.vignetteSprite.visible = this.graphicsQuality !== 'low';
      }
      if (this.screenFlashSprite && this.graphicsQuality === 'low') {
        this.screenFlashSprite.visible = false;
        this.flashT = 0;
      }
    }

    if (typeof settings.screenShakeScale === 'number' && Number.isFinite(settings.screenShakeScale)) {
      this.screenShakeScale = clamp(settings.screenShakeScale, 0, 1.5);
    }

    if (resolutionChanged && this.initialized && !this.destroyed) {
      this.resize();
    }
  }

  /** Alias for applySettings so any caller using setSettings works seamlessly. */
  public setSettings(settings: Partial<SettingsState>): void {
    this.applySettings(settings);
  }

  public async init(container: HTMLElement): Promise<void> {
    if (this.initialized) return;
    this.hostElement = container;

    await this.app.init({
      antialias: false,
      autoDensity: true,
      backgroundAlpha: 1,
      resolution: this.computeTargetResolution(),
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

    // Pre-bake tiny reusable lighting/shadow/vignette textures (ZERO runtime filters)
    this.radialGlowTex = createRadialGlowTexture();
    this.contactShadowTex = createContactShadowTexture();
    this.vignetteTex = createVignetteTexture();

    this.tileLayer.setUtilityTextures(this.radialGlowTex, this.contactShadowTex);
    this.entityLayer.setShadowTexture(this.contactShadowTex);

    this.tileLayer.setQuality(this.graphicsQuality);
    this.entityLayer.setQuality(this.graphicsQuality);
    this.vfxLayer.setQuality(this.graphicsQuality);
    this.debugOverlay.setQuality(this.graphicsQuality);

    // Build ordered 2.5D scene graph (grouped by blend mode for minimal draw calls)
    const groundLayer = new Container();
    groundLayer.label = 'GroundCompositeLayer';
    groundLayer.addChild(
      this.tileLayer.floorContainer,
      this.tileLayer.groundFxContainer,
      this.outbreakLayer.groundContainer,
      this.tileLayer.staticLightContainer,
      this.tileLayer.fogContainer,
      this.tileLayer.lightPoolContainer,
      this.aimIndicator.container,
      this.vfxLayer.groundContainer,
      this.entityLayer.groundFxContainer
    );

    this.worldContainer.addChild(
      groundLayer,
      this.ySortLayer,
      this.vfxLayer.additiveContainer,
      this.entityLayer.overheadContainer,
      this.outbreakLayer.overheadContainer,
      this.vfxLayer.popupContainer,
      this.debugOverlay.worldContainer
    );

    // Screen-space atmospheric vignette (zero GPU filters, hidden on 'low' quality)
    this.vignetteSprite = new Sprite(this.vignetteTex);
    this.vignetteSprite.tint = 0x030712;
    this.vignetteSprite.alpha = 0.65;
    this.vignetteSprite.visible = this.graphicsQuality !== 'low';

    // One screen-space quad for the impact flash (Balanced / High only, alpha <= 0.18).
    this.screenFlashSprite = new Sprite(Texture.WHITE);
    this.screenFlashSprite.tint = 0xffffff;
    this.screenFlashSprite.alpha = 0;
    this.screenFlashSprite.visible = false;

    this.app.stage.addChild(
      this.worldContainer,
      this.vignetteSprite,
      this.screenFlashSprite,
      this.debugOverlay.screenContainer
    );

    this.initialized = true;
    this.lastRenderMs = performance.now();

    window.addEventListener('resize', this.handleViewportResize);
    window.visualViewport?.addEventListener('resize', this.handleViewportResize);
    this.resize();

    // Preload core sprites + active map tileset only (keeps RAM ultra-lean)
    this.assetLoadPromise = this.loadCoreAssetsFromManifest();
    await this.assetLoadPromise;
  }

  public async ensureAssetsLoaded(): Promise<void> {
    if (this._assetsLoaded) return;
    if (!this.assetLoadPromise) {
      this.assetLoadPromise = this.loadCoreAssetsFromManifest();
    }
    await this.assetLoadPromise;
  }

  private async loadCoreAssetsFromManifest(): Promise<void> {
    let manifest: AssetManifest | null = null;
    try {
      const res = await fetch('./assets/manifest.json');
      if (res.ok) {
        manifest = (await res.json()) as AssetManifest;
      }
    } catch {
      manifest = null;
    }

    const spriteUrls: Record<ClassId, string> = { ...DEFAULT_SPRITE_PATHS };
    const sheetUrls: Record<ClassId, string> = { ...DEFAULT_SHEET_PATHS };
    if (manifest?.sprites) {
      for (const id of CLASS_ORDER) {
        const entry = manifest.sprites[id];
        if (entry?.path) spriteUrls[id] = normalizeAssetUrl(entry.path);
      }
    }
    if (manifest?.spriteSheets) {
      for (const id of CLASS_ORDER) {
        const entry = manifest.spriteSheets[id];
        if (entry?.path) sheetUrls[id] = normalizeAssetUrl(entry.path);
      }
    }

    for (const mapKey of MAP_ORDER) {
      const defaults = defaultTilePathsFor(mapKey);
      const fromManifest = manifest?.tiles?.[mapKey];
      this.manifestTileUrls[mapKey] = {
        floor: normalizeAssetUrl(fromManifest?.floor ?? defaults.floor),
        wall: normalizeAssetUrl(fromManifest?.wall ?? defaults.wall),
        crate: normalizeAssetUrl(fromManifest?.crate ?? defaults.crate),
        bush: normalizeAssetUrl(fromManifest?.bush ?? defaults.bush),
        core: normalizeAssetUrl(fromManifest?.core ?? defaults.core),
      };
    }

    this.energyCoreUrl = normalizeAssetUrl(
      manifest?.tiles?.shared?.energy_core ?? DEFAULT_ENERGY_CORE_PATH
    );

    const corePaths = Array.from(
      new Set<string>([
        ...Object.values(sheetUrls),
        ...Object.values(spriteUrls),
        this.energyCoreUrl,
      ])
    );

    const loadedMap = new Map<string, Texture>();
    await Promise.allSettled(
      corePaths.map(async (path) => {
        const tex = await Assets.load<Texture>(path);
        if (tex) loadedMap.set(path, tex);
      })
    );

    if (this.destroyed) return;

    for (const id of CLASS_ORDER) {
      const fallbackTex = loadedMap.get(spriteUrls[id]);
      const sheetTex = loadedMap.get(sheetUrls[id]);

      if (sheetTex && sheetTex.width >= 320 && sheetTex.height >= 80) {
        const frameW = Math.floor(sheetTex.width / 4);
        const frameH = sheetTex.height;
        const idle = new Texture({
          source: sheetTex.source,
          frame: new Rectangle(0, 0, frameW, frameH),
        });
        const walkL = new Texture({
          source: sheetTex.source,
          frame: new Rectangle(frameW, 0, frameW, frameH),
        });
        const walkR = new Texture({
          source: sheetTex.source,
          frame: new Rectangle(frameW * 2, 0, frameW, frameH),
        });
        const attack = new Texture({
          source: sheetTex.source,
          frame: new Rectangle(frameW * 3, 0, frameW, frameH),
        });
        this.slicedFrameTextures.push(idle, walkL, walkR, attack);
        this.spriteAnimTextures[id] = { idle, walkL, walkR, attack };
        this.spriteTextures[id] = idle;
      } else if (fallbackTex) {
        this.spriteTextures[id] = fallbackTex;
        this.spriteAnimTextures[id] = {
          idle: fallbackTex,
          walkL: fallbackTex,
          walkR: fallbackTex,
          attack: fallbackTex,
        };
      }
    }
    this.energyCoreTex = loadedMap.get(this.energyCoreUrl) ?? null;

    this.entityLayer.setTextures(this.spriteTextures);
    this.entityLayer.setAnimationTextures(this.spriteAnimTextures);
    await this.loadMapTileset(this.activeMapId);
    this._assetsLoaded = true;
  }

  private async loadMapTileset(mapId: MapId): Promise<void> {
    if (this.destroyed) return;
    if (this.loadedTileMapId === mapId && this.tileTexturesByMap[mapId].floor) {
      this.tileLayer.setTextures(this.tileTexturesByMap[mapId]);
      return;
    }

    const prevMapId = this.loadedTileMapId;
    const gen = ++this.tileLoadGeneration;
    const paths = this.manifestTileUrls[mapId];
    const urls = [paths.floor, paths.wall, paths.crate, paths.bush, paths.core];

    const loaded = new Map<string, Texture>();
    await Promise.allSettled(
      urls.map(async (url) => {
        const tex = await Assets.load<Texture>(url);
        if (tex) loaded.set(url, tex);
      })
    );

    if (this.destroyed || gen !== this.tileLoadGeneration) return;

    this.tileTexturesByMap[mapId] = {
      floor: loaded.get(paths.floor) ?? null,
      wall: loaded.get(paths.wall) ?? null,
      crate: loaded.get(paths.crate) ?? null,
      bush: loaded.get(paths.bush) ?? null,
      corePedestal: loaded.get(paths.core) ?? null,
      energyCore: this.energyCoreTex,
    };
    this.loadedTileMapId = mapId;

    if (this.activeMapId === mapId) {
      this.tileLayer.setTextures(this.tileTexturesByMap[mapId]);
    }

    // Unload previous idle map tileset to keep GPU/RAM footprint minimal
    if (prevMapId && prevMapId !== mapId) {
      const prevPaths = this.manifestTileUrls[prevMapId];
      this.tileTexturesByMap[prevMapId] = createEmptyTileTextureSet();
      void Assets.unload([
        prevPaths.floor,
        prevPaths.wall,
        prevPaths.crate,
        prevPaths.bush,
        prevPaths.core,
      ]).catch(() => {
        // Ignore unload errors if already evicted
      });
    }
  }

  public setMap(mapId: MapId, grid?: TileType[][]): void {
    this.activeMapId = mapId;
    if (this.initialized) {
      this.app.renderer.background.color = MAPS[mapId].theme.ambientHex;
    }
    this.tileLayer.setTextures(this.tileTexturesByMap[mapId]);
    this.tileLayer.configureMap(mapId, grid);
    this.vfxLayer.clear();
    this.outbreakLayer.clear();
    this.cameraInitialized = false;
    this.camLeadX = 0;
    this.camLeadY = 0;

    void this.ensureAssetsLoaded().then(() => {
      if (!this.destroyed && this.activeMapId === mapId) {
        return this.loadMapTileset(mapId);
      }
      return undefined;
    });
  }

  private triggerFlash(peak: number): void {
    if (this.graphicsQuality === 'low') return;
    this.flashPeak = Math.min(FLASH_MAX_ALPHA, Math.max(this.flashPeak, peak));
    this.flashT = FLASH_SEC;
  }

  public pushEvents(events: SimulationEvent[]): void {
    if (!events || events.length === 0) return;
    this.vfxLayer.pushEvents(events);
    this.entityLayer.pushEvents(events);

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      switch (ev.type) {
        case 'bomb':
          this.addTrauma(0.36, ev.x, ev.y);
          break;
        case 'super':
          this.addTrauma(0.28, ev.x, ev.y);
          break;
        case 'bossSpawn':
          this.addTrauma(0.45, ev.x, ev.y);
          break;
        case 'bossSlam':
          this.addTrauma(0.42, ev.x, ev.y);
          break;
        case 'hyperSurge':
          this.addTrauma(0.24, ev.x, ev.y);
          break;
        case 'bountyClaimed':
          this.addTrauma(0.26, ev.x, ev.y);
          break;
        case 'augmentPick':
          this.addTrauma(0.22, ev.x, ev.y);
          break;
        case 'chainLightning':
          this.addTrauma(0.08, ev.x, ev.y);
          break;
        case 'thorns':
          this.addTrauma(0.09, ev.x, ev.y);
          break;
        case 'phoenixRevive':
          this.addTrauma(0.45, ev.x, ev.y);
          break;
        case 'supplyPickup':
          this.addTrauma(0.12, ev.x, ev.y);
          break;
        case 'controlCapture':
          this.addTrauma(0.32, ev.x, ev.y);
          break;
        case 'multikill':
          this.addTrauma(0.34, ev.x, ev.y);
          this.zoomPunch = Math.max(this.zoomPunch, KILL_ZOOM_PUNCH * 1.5);
          this.triggerFlash(0.12);
          break;
        case 'kill':
          this.addTrauma(0.28, ev.x, ev.y);
          this.zoomPunch = Math.max(this.zoomPunch, KILL_ZOOM_PUNCH);
          this.triggerFlash(0.07);
          break;
        case 'finalKill':
          this.addTrauma(0.4, ev.x, ev.y);
          this.zoomPunch = Math.max(this.zoomPunch, KILL_ZOOM_PUNCH * 1.7);
          this.triggerFlash(FLASH_MAX_ALPHA);
          break;
        case 'surge':
        case 'emp':
          this.addTrauma(0.3, ev.x, ev.y);
          this.triggerFlash(0.14);
          break;
        case 'squadWipe':
          this.addTrauma(0.45, ev.x, ev.y);
          this.triggerFlash(FLASH_MAX_ALPHA);
          break;
        case 'breachOpen':
          this.addTrauma(0.26, ev.x, ev.y);
          break;
        case 'downed':
          this.addTrauma(0.2, ev.x, ev.y);
          break;
        case 'revived':
          this.addTrauma(0.12, ev.x, ev.y);
          this.triggerFlash(0.08);
          break;
        case 'jumpPad':
          this.addTrauma(0.16, ev.x, ev.y);
          break;
        case 'overcharge':
          this.addTrauma(0.2, ev.x, ev.y);
          break;
        case 'crateBreak':
          this.addTrauma(0.16, ev.x, ev.y);
          break;
        case 'flash':
          this.addTrauma(0.12, ev.x, ev.y);
          break;
        case 'hit':
          this.addTrauma(0.08, ev.x, ev.y);
          break;
        default:
          break;
      }
    }
  }

  public addTrauma(amount: number, sourceX?: number, sourceY?: number): void {
    const scaled = amount * this.screenShakeScale;
    if (scaled <= 0.001) return;
    this.trauma = clamp(this.trauma + scaled, 0, 1);

    // Subtle directional kick away from explosion / impact point
    if (sourceX !== undefined && sourceY !== undefined) {
      const dx = this.camX - sourceX;
      const dy = this.camY - sourceY;
      const len = Math.hypot(dx, dy);
      if (len > 4) {
        const kick = Math.min(10, scaled * 18);
        this.dirShakeX = clamp(this.dirShakeX + (dx / len) * kick, -14, 14);
        this.dirShakeY = clamp(this.dirShakeY + (dy / len) * kick, -14, 14);
      }
    }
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
    this.camLeadX = 0;
    this.camLeadY = 0;
    this.cameraInitialized = true;
    this.trauma = 0;
    this.dirShakeX = 0;
    this.dirShakeY = 0;
  }

  public resize(): void {
    if (!this.initialized || this.destroyed) return;
    if (this.app.renderer) {
      const targetRes = this.computeTargetResolution();
      if (this.app.renderer.resolution !== targetRes) {
        this.app.renderer.resolution = targetRes;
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

    // Anti-Zoom-Cheat Fixed FOV: never reveal more than 19x12 tiles
    const minZoomW = this.viewWidth / (TARGET_VISIBLE_TILES_W * TILE_SIZE);
    const minZoomH = this.viewHeight / (TARGET_VISIBLE_TILES_H * TILE_SIZE);
    this.baseZoom = Math.max(minZoomW, minZoomH);
    this.zoom = this.baseZoom;
    this.worldContainer.scale.set(this.zoom, this.zoom);

    if (this.vignetteSprite) {
      this.vignetteSprite.width = this.viewWidth;
      this.vignetteSprite.height = this.viewHeight;
    }
    if (this.screenFlashSprite) {
      this.screenFlashSprite.width = this.viewWidth;
      this.screenFlashSprite.height = this.viewHeight;
    }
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
    // Visual-only slow motion: everything animated below runs on the scaled clock.
    const vdt = dt * this._timeScale;
    this.animElapsed += vdt;

    const clampedAlpha = clamp(alpha, 0, 1);
    const player = snapshot.player;
    const viewerTeam: TeamId = player?.team ?? 'blue';
    this.activeMode = snapshot.mode ?? 'core_grab';

    // Mode-aware atmospheric edge vignette + low-HP screen pulse.
    const hpFrac = player ? clamp(player.hp / Math.max(1, player.maxHp), 0, 1) : 1;
    const lowHp = Boolean(player && player.alive && hpFrac < 0.3);
    const lowHpPulse = lowHp ? 0.5 + 0.5 * Math.sin(this.animElapsed * (hpFrac < 0.15 ? 11 : 7)) : 0;

    if (this.vignetteSprite) {
      const showVig = this.graphicsQuality !== 'low' || lowHp;
      this.vignetteSprite.visible = showVig;
      if (showVig) {
        if (lowHp) {
          this.vignetteSprite.tint = 0x4a0612;
          this.vignetteSprite.alpha = 0.42 + lowHpPulse * 0.34;
        } else if (this.activeMode === 'horde') {
          const isHighWaveOrBoss =
            Boolean(snapshot.horde?.bossActive) ||
            Boolean(snapshot.horde?.endless) ||
            (snapshot.horde?.wave ?? 0) >= 5;
          const bossPulse = isHighWaveOrBoss
            ? (snapshot.horde?.bossEnraged ? 0.14 : 0.09) * (0.5 + 0.5 * Math.sin(this.animElapsed * 4.5))
            : 0;
          this.vignetteSprite.tint = isHighWaveOrBoss ? 0x2a0610 : 0x05140c;
          this.vignetteSprite.alpha = (isHighWaveOrBoss ? 0.74 : 0.68) + bossPulse;
        } else {
          this.vignetteSprite.tint = 0x030712;
          this.vignetteSprite.alpha = this.graphicsQuality === 'high' ? 0.6 : 0.5;
        }
      }
    }

    if (this.screenFlashSprite) {
      if (this.flashT > 0) {
        this.flashT = Math.max(0, this.flashT - dt);
        this.screenFlashSprite.alpha = this.flashPeak * (this.flashT / FLASH_SEC);
        this.screenFlashSprite.visible = this.screenFlashSprite.alpha > 0.002;
        if (this.flashT <= 0) this.flashPeak = 0;
      } else if (this.screenFlashSprite.visible) {
        this.screenFlashSprite.visible = false;
      }
    }

    // Kill zoom punch: 1.03 -> 1.0 over about a quarter of a second.
    if (this.zoomPunch > 0) {
      this.zoomPunch = Math.max(0, this.zoomPunch - dt * 0.12);
    }

    // Sync screenShake from simulation state if provided
    if (snapshot.screenShake > 0) {
      this.trauma = Math.max(this.trauma, clamp(snapshot.screenShake, 0, 1));
    }

    // Update camera position, aim-lead & directional trauma shake
    this.updateCamera(snapshot, clampedAlpha, input, dt);

    // Begin batched dynamic additive light pool frame (1 draw call for entire arena!)
    this.tileLayer.beginLightPools();

    const liveCrateHp = crateHp ?? (snapshot as { crateHp?: number[][] }).crateHp;
    this.tileLayer.update(
      snapshot.grid,
      snapshot.brawlers,
      snapshot.cores,
      viewerTeam,
      this.animElapsed,
      vdt,
      (x, y) => this.vfxLayer.spawnCrateBreak(x, y),
      snapshot.crateRespawns,
      liveCrateHp,
      this.activeMode,
      snapshot.jumpPads,
      snapshot.overchargeNodes,
      snapshot.controlZone,
      this.collectSupplyDrops(snapshot)
    );

    this.aimIndicator.update(player, clampedAlpha, input, snapshot.grid, this.animElapsed);

    this.entityLayer.update(
      snapshot.brawlers,
      clampedAlpha,
      viewerTeam,
      this.animElapsed,
      vdt,
      this.activeMode,
      this.emitLightPool,
      Boolean(snapshot.horde?.bossEnraged)
    );

    this.vfxLayer.update(
      snapshot.zones,
      snapshot.projectiles,
      snapshot.particles,
      snapshot.popups,
      clampedAlpha,
      this.animElapsed,
      vdt,
      snapshot.brawlers,
      viewerTeam,
      player?.classId ?? 'brawler',
      this.emitLightPool
    );

    // Dead Circuit: breach barricades, buy stations, downed markers (snapshot-driven only).
    this.outbreakLayer.update(snapshot.outbreak, snapshot.brawlers, this.animElapsed, vdt, this.emitLightPool);

    this.tileLayer.endLightPools();

    this.debugOverlay.update(snapshot, clampedAlpha, dt, poolCounts);
  }

  /**
   * Supply drops: Horde keeps them on `horde.supplyDrops`; Dead Circuit Surge drops are read
   * from the same list when present, or from an additive `outbreak.supplyDrops` if the
   * simulation exposes one.
   */
  private collectSupplyDrops(snapshot: SimulationSnapshot): SupplyDropState[] {
    const horde = snapshot.horde?.supplyDrops ?? [];
    const outbreakDrops = (snapshot.outbreak as { supplyDrops?: SupplyDropState[] } | null)
      ?.supplyDrops;
    if (!outbreakDrops || outbreakDrops.length === 0) return horde;
    if (horde.length === 0) return outbreakDrops;
    return horde.concat(outbreakDrops);
  }

  private updateCamera(
    snapshot: SimulationSnapshot,
    alpha: number,
    input: InputState | undefined,
    dt: number
  ): void {
    const scopingPlayer = snapshot.player;
    const scoped =
      scopingPlayer !== null &&
      scopingPlayer.gadgetId === 'hunter_scope' &&
      scopingPlayer.gadget.active;

    // Subtle dynamic camera zoom-out during dense multi-enemy brawls or active Boss fights
    let brawlZoomMult = 1;
    if (scopingPlayer && scopingPlayer.alive) {
      let nearbyEnemies = 0;
      let nearbyBoss = false;
      const threatDistSq = (TILE_SIZE * 8.5) ** 2;
      for (let i = 0; i < snapshot.brawlers.length; i++) {
        const other = snapshot.brawlers[i];
        if (!other.alive || other.team === scopingPlayer.team) continue;
        const dx = other.x - scopingPlayer.x;
        const dy = other.y - scopingPlayer.y;
        if (dx * dx + dy * dy <= threatDistSq) {
          nearbyEnemies++;
          if (other.isZombie && other.zombieArchetype === 'boss') {
            nearbyBoss = true;
          }
        }
      }
      if (nearbyBoss || nearbyEnemies >= 4) {
        brawlZoomMult = 0.93;
      } else if (nearbyEnemies === 3) {
        brawlZoomMult = 0.96;
      }
    }

    // Intro ceremony: wide establishing shot that eases into the gameplay FOV.
    if (this._introActive) {
      this.introT += dt / this.introDuration;
      if (this.introT >= 1) {
        this.introT = 1;
        this._introActive = false;
      }
    }
    const introEase = this._introActive ? this.introT * this.introT * (3 - 2 * this.introT) : 1;
    const introZoomMult = this._introActive ? lerp(0.6, 1, introEase) : 1;

    const targetZoom =
      this.baseZoom * (scoped ? 0.82 : 1) * brawlZoomMult * introZoomMult * (1 + this.zoomPunch);
    if (Math.abs(targetZoom - this.zoom) > 0.0001) {
      this.zoom += (targetZoom - this.zoom) * (1 - Math.exp(-5.5 * dt));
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

        // Subtle camera aim-lead for crisp forward sightline
        let desiredLeadX = 0;
        let desiredLeadY = 0;
        if (input && input.isAiming) {
          const leadDist = scoped ? 52 : 34;
          desiredLeadX = Math.cos(input.aimAngle) * leadDist;
          desiredLeadY = Math.sin(input.aimAngle) * leadDist;
        } else if (player.vx * player.vx + player.vy * player.vy > 400) {
          const spd = Math.hypot(player.vx, player.vy);
          desiredLeadX = (player.vx / spd) * 18;
          desiredLeadY = (player.vy / spd) * 18;
        }
        const leadSmooth = 1 - Math.exp(-5.5 * dt);
        this.camLeadX = lerp(this.camLeadX, desiredLeadX, leadSmooth);
        this.camLeadY = lerp(this.camLeadY, desiredLeadY, leadSmooth);
      } else {
        targetX = this.camX;
        targetY = this.camY;
        const decay = 1 - Math.exp(-4 * dt);
        this.camLeadX = lerp(this.camLeadX, 0, decay);
        this.camLeadY = lerp(this.camLeadY, 0, decay);
      }
    }

    if (this._introActive) {
      // Fly from the far end of the arena down to the player, with no aim-lead wobble.
      targetX = lerp(WORLD_WIDTH * 0.5, targetX, introEase);
      targetY = lerp(WORLD_HEIGHT * 0.14, targetY, introEase);
      this.camLeadX = 0;
      this.camLeadY = 0;
    }

    const desiredCamX = targetX + this.camLeadX;
    const desiredCamY = targetY + this.camLeadY;

    if (!this.cameraInitialized || this._introActive) {
      this.camX = targetX;
      this.camY = targetY;
      this.cameraInitialized = true;
    } else {
      const smooth = 1 - Math.exp(-9.5 * dt);
      this.camX = lerp(this.camX, desiredCamX, smooth);
      this.camY = lerp(this.camY, desiredCamY, smooth);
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

    // Trauma-based + directional recoil screen shake (shake = trauma^2)
    this.trauma = Math.max(0, this.trauma - dt * 1.95);
    const dirDecay = Math.exp(-14 * dt);
    this.dirShakeX *= dirDecay;
    this.dirShakeY *= dirDecay;
    const shake = this.trauma * this.trauma;
    const shakeX =
      (shake > 0.0005 ? Math.sin(this.animElapsed * 59) * 16 * shake : 0) + this.dirShakeX;
    const shakeY =
      (shake > 0.0005 ? Math.cos(this.animElapsed * 51) * 16 * shake : 0) + this.dirShakeY;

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
    this.outbreakLayer.destroy();
    this.debugOverlay.destroy();
    if (this.vignetteSprite) {
      this.vignetteSprite.destroy();
      this.vignetteSprite = null;
    }
    if (this.screenFlashSprite) {
      this.screenFlashSprite.destroy();
      this.screenFlashSprite = null;
    }
    this.radialGlowTex?.destroy(true);
    this.contactShadowTex?.destroy(true);
    this.vignetteTex?.destroy(true);
    for (let i = 0; i < this.slicedFrameTextures.length; i++) {
      this.slicedFrameTextures[i].destroy(false);
    }
    this.slicedFrameTextures.length = 0;
    if (this.initialized) {
      this.app.destroy(true, { children: true });
      this.initialized = false;
    }
  }
}
