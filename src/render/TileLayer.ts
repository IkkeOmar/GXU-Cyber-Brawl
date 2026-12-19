import { Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import {
  CENTRAL_CORE_TILE,
  GRID_HEIGHT,
  GRID_WIDTH,
  MAPS,
  TILE_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  tileToWorldCenter,
} from '../data/maps';
import type {
  BrawlerState,
  ControlZoneState,
  CorePickup,
  CrateRespawnEntry,
  GameMode,
  GraphicsQuality,
  JumpPadState,
  MapId,
  OverchargeNodeState,
  SupplyDropKind,
  SupplyDropState,
  TeamId,
  TileType,
} from '../types';
import {
  bakeArenaOcclusion,
  createFogTexture,
  createWallShadeTexture,
  staticLightPoolsFor,
} from './ArenaBake';

export interface TileTextureSet {
  floor: Texture | null;
  wall: Texture | null;
  crate: Texture | null;
  bush: Texture | null;
  corePedestal: Texture | null;
  energyCore: Texture | null;
}

interface BushEntry {
  col: number;
  row: number;
  cx: number;
  cy: number;
  sprite: Sprite;
  phase: number;
  alpha: number;
}

interface CoreVisual {
  container: Container;
  shadow: Sprite;
  glow: Graphics;
  sprite: Sprite;
}

interface AmbientMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  colorIndex: 0 | 1;
}

const MAX_LIGHT_POOLS = 64;
const MAX_AMBIENT_MOTES = 42;
const FOG_DRIFT_X = 9;
const FOG_DRIFT_Y = 5;

function parseHex(hex: string, fallback = 0x22e6ff): number {
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isNaN(n) ? fallback : n;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

interface SupplyDropLook {
  base: number;
  trim: number;
  glyph: number;
  /** Dead Circuit Surge drops get the extra rotating ground halo. */
  surge: boolean;
}

function supplyDropLook(kind: SupplyDropKind): SupplyDropLook {
  switch (kind) {
    case 'overcharge':
      return { base: 0xfacc15, trim: 0x38bdf8, glyph: 0xfef08a, surge: false };
    case 'full_charge':
      return { base: 0xc084fc, trim: 0xfef08a, glyph: 0xfef08a, surge: true };
    case 'double_salvage':
      return { base: 0xfbbf24, trim: 0xfff7ed, glyph: 0xfde68a, surge: true };
    case 'emp':
      return { base: 0x38bdf8, trim: 0xe0f2fe, glyph: 0x7dd3fc, surge: true };
    case 'overclock':
      return { base: 0xff3b5c, trim: 0xfde047, glyph: 0xfde047, surge: true };
    case 'medkit':
    default:
      return { base: 0x22f59a, trim: 0x86efac, glyph: 0xffffff, surge: false };
  }
}

function strokeArc(
  g: Graphics,
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
  style: { color: number; width: number; alpha: number; cap?: 'butt' | 'round' | 'square' },
  anticlockwise = false
): void {
  g.moveTo(cx + Math.cos(start) * r, cy + Math.sin(start) * r)
    .arc(cx, cy, r, start, end, anticlockwise)
    .stroke(style);
}

export class TileLayer {
  public readonly floorContainer = new Container();
  public readonly groundFxContainer = new Container();
  public readonly staticLightContainer = new Container();
  public readonly lightPoolContainer = new Container();
  public readonly fogContainer = new Container();
  private readonly ySortContainer: Container;

  private readonly floorBorder = new Graphics();
  private readonly arenaVignette = new Graphics();
  private readonly wallShadowGfx = new Graphics();
  private readonly crateShadowGfx = new Graphics();
  private readonly tileRimGfx = new Graphics();
  private readonly objectiveGroundGfx = new Graphics();
  private readonly objectiveAdditiveGfx = new Graphics();
  private readonly bushGlowGfx = new Graphics();
  private readonly coreAura = new Graphics();
  private readonly respawnTelegraphGfx = new Graphics();
  private readonly ambientGfx = new Graphics();
  private readonly crateDamageGfx = new Graphics();

  private floorTiling: TilingSprite | null = null;
  private pedestalSprite: Sprite | null = null;
  private occlusionSprite: Sprite | null = null;
  private fogTiling: TilingSprite | null = null;
  private wallShadeSprites: Sprite[] = [];
  private readonly staticPoolSprites: Sprite[] = [];
  private glowTexture: Texture = Texture.EMPTY;
  private fogTexture: Texture = Texture.EMPTY;
  private wallShadeTexture: Texture = Texture.EMPTY;

  private mapId: MapId = 'cavern';
  private quality: GraphicsQuality = 'high';
  private shadowTexture: Texture = Texture.EMPTY;

  private textures: TileTextureSet = {
    floor: null,
    wall: null,
    crate: null,
    bush: null,
    corePedestal: null,
    energyCore: null,
  };

  private wallSprites: Sprite[] = [];
  private wallCoords: Array<{ c: number; r: number }> = [];
  private crateMap = new Map<string, Sprite>();
  private bushEntries: BushEntry[] = [];
  private coreVisuals = new Map<string, CoreVisual>();
  private ghostCratePool = new Map<string, Sprite>();
  private readonly lightPoolSprites: Sprite[] = [];
  private lightPoolCursor = 0;

  private builtGridHash = '';
  private maxObservedCrateHp = 2200;

  private readonly ambientMotes: AmbientMote[] = [];
  private readonly activeCoreIds = new Set<string>();
  private readonly activeGhostKeys = new Set<string>();

  constructor(ySortContainer: Container) {
    this.ySortContainer = ySortContainer;
    this.floorContainer.label = 'TileFloorLayer';
    this.groundFxContainer.label = 'TileGroundFxLayer';
    this.lightPoolContainer.label = 'DynamicLightPoolLayer';

    this.tileRimGfx.blendMode = 'add';
    this.objectiveAdditiveGfx.blendMode = 'add';
    this.bushGlowGfx.blendMode = 'add';
    this.coreAura.blendMode = 'add';
    this.respawnTelegraphGfx.blendMode = 'add';
    this.ambientGfx.blendMode = 'add';
    this.crateDamageGfx.zIndex = WORLD_HEIGHT + 12;

    this.floorContainer.addChild(this.floorBorder, this.arenaVignette);
    this.groundFxContainer.addChild(
      this.wallShadowGfx,
      this.crateShadowGfx,
      this.objectiveGroundGfx,
      this.tileRimGfx,
      this.bushGlowGfx,
      this.coreAura,
      this.objectiveAdditiveGfx,
      this.respawnTelegraphGfx,
      this.ambientGfx
    );
    this.ySortContainer.addChild(this.crateDamageGfx);

    this.initAmbientMotes();
  }

  public setUtilityTextures(glowTex: Texture, shadowTex: Texture): void {
    this.shadowTexture = shadowTex;
    this.glowTexture = glowTex;

    if (this.staticPoolSprites.length === 0) {
      for (let i = 0; i < 6; i++) {
        const spr = new Sprite(glowTex);
        spr.anchor.set(0.5);
        spr.blendMode = 'add';
        spr.visible = false;
        this.staticLightContainer.addChild(spr);
        this.staticPoolSprites.push(spr);
      }
    } else {
      for (let i = 0; i < this.staticPoolSprites.length; i++) {
        this.staticPoolSprites[i].texture = glowTex;
      }
    }
    this.applyStaticLightPools();

    if (this.lightPoolSprites.length === 0) {
      for (let i = 0; i < MAX_LIGHT_POOLS; i++) {
        const spr = new Sprite(glowTex);
        spr.anchor.set(0.5);
        spr.blendMode = 'add';
        spr.visible = false;
        this.lightPoolContainer.addChild(spr);
        this.lightPoolSprites.push(spr);
      }
    } else {
      for (let i = 0; i < this.lightPoolSprites.length; i++) {
        this.lightPoolSprites[i].texture = glowTex;
      }
    }

    for (const cv of this.coreVisuals.values()) {
      cv.shadow.texture = shadowTex;
    }
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const enablePools = quality !== 'low';
    this.lightPoolContainer.visible = enablePools;
    // Drifting fog is a Balanced/High extra; Low stays on the baked look only.
    this.fogContainer.visible = quality !== 'low';
    this.applyStaticLightPools();
    if (!enablePools) {
      this.ambientGfx.clear();
      this.bushGlowGfx.clear();
      this.hideUnusedLightPools(0);
    }
  }

  /** Static per-theme light pools: fixed sprites, so they cost nothing per frame. */
  private applyStaticLightPools(): void {
    const pools = staticLightPoolsFor(this.mapId);
    const max = this.quality === 'low' ? 3 : pools.length;
    for (let i = 0; i < this.staticPoolSprites.length; i++) {
      const spr = this.staticPoolSprites[i];
      const pool = i < max ? pools[i] : undefined;
      if (!pool || this.glowTexture === Texture.EMPTY) {
        spr.visible = false;
        continue;
      }
      spr.visible = true;
      spr.position.set(pool.x, pool.y);
      spr.width = pool.radius * 2;
      spr.height = pool.radius * 1.55;
      spr.tint = pool.color;
      spr.alpha = pool.alpha;
    }
  }

  private initAmbientMotes(): void {
    for (let i = 0; i < MAX_AMBIENT_MOTES; i++) {
      this.ambientMotes.push({
        x: ((i * 197 + 41) % WORLD_WIDTH) + 12,
        y: ((i * 313 + 73) % WORLD_HEIGHT) + 12,
        vx: ((i % 5) - 2) * 5.5,
        vy: -9 - (i % 4) * 5.0,
        radius: 1.5 + (i % 3) * 0.95,
        alpha: 0.16 + (i % 4) * 0.08,
        phase: i * 0.65,
        colorIndex: (i % 2) as 0 | 1,
      });
    }
  }

  public setTextures(textures: TileTextureSet): void {
    this.textures = textures;
    this.applyTexturesToExisting();
  }

  public configureMap(mapId: MapId, grid?: TileType[][]): void {
    this.mapId = mapId;
    this.maxObservedCrateHp = 2200;
    const activeGrid = grid ?? MAPS[mapId].grid;
    this.rebuildStaticTiles(activeGrid);
    this.applyStaticLightPools();
  }

  private applyTexturesToExisting(): void {
    if (this.floorTiling && this.textures.floor) {
      this.floorTiling.texture = this.textures.floor;
      const texW = Math.max(1, this.textures.floor.width);
      const texH = Math.max(1, this.textures.floor.height);
      const scale = (TILE_SIZE * 2) / texW;
      this.floorTiling.tileScale.set(scale, (TILE_SIZE * 2) / texH);
    }
    if (this.pedestalSprite && this.textures.corePedestal) {
      this.pedestalSprite.texture = this.textures.corePedestal;
    }
    if (this.textures.wall) {
      for (const s of this.wallSprites) {
        s.texture = this.textures.wall;
      }
    }
    if (this.textures.crate) {
      for (const s of this.crateMap.values()) {
        s.texture = this.textures.crate;
      }
      for (const gs of this.ghostCratePool.values()) {
        gs.texture = this.textures.crate;
      }
    }
    if (this.textures.bush) {
      for (const b of this.bushEntries) {
        b.sprite.texture = this.textures.bush;
      }
    }
    if (this.textures.energyCore) {
      for (const cv of this.coreVisuals.values()) {
        cv.sprite.texture = this.textures.energyCore;
      }
    }
  }

  private clearBuiltTiles(): void {
    for (const s of this.wallSprites) {
      s.removeFromParent();
      s.destroy();
    }
    this.wallSprites = [];
    this.wallCoords = [];

    for (const s of this.wallShadeSprites) {
      s.removeFromParent();
      s.destroy();
    }
    this.wallShadeSprites = [];

    if (this.occlusionSprite) {
      this.occlusionSprite.removeFromParent();
      this.occlusionSprite.texture.destroy(true);
      this.occlusionSprite.destroy();
      this.occlusionSprite = null;
    }
    if (this.fogTiling) {
      this.fogTiling.removeFromParent();
      this.fogTiling.destroy();
      this.fogTiling = null;
    }

    for (const s of this.crateMap.values()) {
      s.removeFromParent();
      s.destroy();
    }
    this.crateMap.clear();

    for (const gs of this.ghostCratePool.values()) {
      gs.removeFromParent();
      gs.destroy();
    }
    this.ghostCratePool.clear();

    for (const b of this.bushEntries) {
      b.sprite.removeFromParent();
      b.sprite.destroy();
    }
    this.bushEntries = [];

    if (this.floorTiling) {
      this.floorTiling.removeFromParent();
      this.floorTiling.destroy();
      this.floorTiling = null;
    }

    if (this.pedestalSprite) {
      this.pedestalSprite.removeFromParent();
      this.pedestalSprite.destroy();
      this.pedestalSprite = null;
    }
  }

  private computeGridSignature(mapId: MapId, grid: TileType[][]): string {
    let sig = `${mapId}:`;
    for (let r = 0; r < grid.length; r++) {
      sig += grid[r].join('');
    }
    return sig;
  }

  private createCrateSprite(col: number, row: number): Sprite {
    const sprite = new Sprite(this.textures.crate ?? Texture.EMPTY);
    sprite.anchor.set(0.5, 0.9);
    sprite.position.set(col * TILE_SIZE + TILE_SIZE * 0.5, (row + 1) * TILE_SIZE);
    sprite.width = TILE_SIZE * 1.06;
    sprite.height = TILE_SIZE * 1.2;
    sprite.zIndex = (row + 1) * TILE_SIZE;
    this.ySortContainer.addChild(sprite);
    return sprite;
  }

  private rebuildStaticTiles(grid: TileType[][]): void {
    this.clearBuiltTiles();
    const theme = MAPS[this.mapId].theme;
    const accentColor = parseHex(theme.wallAccent, 0x22e6ff);
    const coreGlowColor = parseHex(theme.coreGlow, 0xc084fc);
    const ambientColor = parseHex(theme.ambientHex, 0x070b12);

    // Seamless HD tiling floor (deepened/desaturated slightly for 3-tier anti-chaos readability)
    const floorTex = this.textures.floor ?? Texture.EMPTY;
    this.floorTiling = new TilingSprite({
      texture: floorTex,
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
    });
    const fw = Math.max(1, floorTex.width || 128);
    const fh = Math.max(1, floorTex.height || 128);
    this.floorTiling.tileScale.set((TILE_SIZE * 2) / fw, (TILE_SIZE * 2) / fh);
    // Mid-value floor: bright enough that characters and their rings pop against it.
    this.floorTiling.tint = 0xdbe4f0;
    this.floorTiling.alpha = 0.96;
    this.floorContainer.addChildAt(this.floorTiling, 0);

    // ONE baked multiply texture for the whole arena (AO + soft cast shadows + floor variance).
    // Drawn above the floor and below every actor, so rings, HP bars and sprites stay clean.
    this.occlusionSprite = new Sprite(bakeArenaOcclusion(grid, this.mapId));
    this.occlusionSprite.blendMode = 'multiply';
    this.occlusionSprite.position.set(0, 0);
    this.floorContainer.addChild(this.occlusionSprite);

    // Drifting ground haze (Balanced / High only) — a baked tiling texture, no filters.
    if (this.fogTexture !== Texture.EMPTY) {
      this.fogTexture.destroy(true);
    }
    this.fogTexture = createFogTexture();
    this.fogTiling = new TilingSprite({
      texture: this.fogTexture,
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
    });
    this.fogTiling.alpha = 0.5;
    this.fogContainer.addChild(this.fogTiling);

    if (this.wallShadeTexture !== Texture.EMPTY) {
      this.wallShadeTexture.destroy(true);
    }
    this.wallShadeTexture = createWallShadeTexture(this.mapId);

    // Subtle cyber tile seams & perimeter border
    this.floorBorder.clear();
    for (let c = 0; c <= GRID_WIDTH; c++) {
      const x = c * TILE_SIZE;
      this.floorBorder.moveTo(x, 0).lineTo(x, WORLD_HEIGHT);
    }
    for (let r = 0; r <= GRID_HEIGHT; r++) {
      const y = r * TILE_SIZE;
      this.floorBorder.moveTo(0, y).lineTo(WORLD_WIDTH, y);
    }
    this.floorBorder.stroke({ color: accentColor, width: 1, alpha: 0.055 });

    // Outer neon boundary trim
    this.floorBorder
      .rect(1, 1, WORLD_WIDTH - 2, WORLD_HEIGHT - 2)
      .stroke({ color: accentColor, width: 3, alpha: 0.58 });

    // Subtle midfield tactical line & center core ring markings
    const coreCenter = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    this.floorBorder
      .moveTo(0, coreCenter.y)
      .lineTo(coreCenter.x - TILE_SIZE * 2.4, coreCenter.y)
      .moveTo(coreCenter.x + TILE_SIZE * 2.4, coreCenter.y)
      .lineTo(WORLD_WIDTH, coreCenter.y)
      .stroke({ color: accentColor, width: 1.5, alpha: 0.14 });

    this.floorBorder
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * 2.2)
      .stroke({ color: coreGlowColor, width: 2, alpha: 0.24 });
    this.floorBorder
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * 1.18)
      .stroke({ color: coreGlowColor, width: 1.5, alpha: 0.34 });

    // Out-of-bounds darkness frame + soft arena edge shadow
    this.arenaVignette.clear();
    const pad = 420;
    this.arenaVignette
      .rect(-pad, -pad, WORLD_WIDTH + pad * 2, pad)
      .rect(-pad, WORLD_HEIGHT, WORLD_WIDTH + pad * 2, pad)
      .rect(-pad, 0, pad, WORLD_HEIGHT)
      .rect(WORLD_WIDTH, 0, pad, WORLD_HEIGHT)
      .fill({ color: ambientColor, alpha: 0.92 });

    const bands: readonly [number, number][] = [
      [18, 0.36],
      [44, 0.2],
      [80, 0.1],
    ];
    for (const [thickness, alpha] of bands) {
      this.arenaVignette
        .rect(0, 0, WORLD_WIDTH, thickness)
        .rect(0, WORLD_HEIGHT - thickness, WORLD_WIDTH, thickness)
        .rect(0, thickness, thickness, WORLD_HEIGHT - thickness * 2)
        .rect(WORLD_WIDTH - thickness, thickness, thickness, WORLD_HEIGHT - thickness * 2)
        .fill({ color: 0x03050a, alpha });
    }

    // Central objective core pedestal on ground layer
    const pedestalTex = this.textures.corePedestal ?? Texture.EMPTY;
    this.pedestalSprite = new Sprite(pedestalTex);
    this.pedestalSprite.anchor.set(0.5, 0.5);
    this.pedestalSprite.position.set(coreCenter.x, coreCenter.y);
    this.pedestalSprite.width = TILE_SIZE * 1.48;
    this.pedestalSprite.height = TILE_SIZE * 1.48;
    this.groundFxContainer.addChildAt(this.pedestalSprite, 0);

    // 2.5D Directional Cast Shadows + Beveled Neon Wall Rim Highlights
    this.wallShadowGfx.clear();
    this.tileRimGfx.clear();

    for (let r = 0; r < GRID_HEIGHT; r++) {
      const row = grid[r];
      if (!row) continue;
      for (let c = 0; c < GRID_WIDTH; c++) {
        const tile = row[c];
        const x = c * TILE_SIZE;
        const y = r * TILE_SIZE;

        if (tile === 1) {
          this.wallCoords.push({ c, r });
          const hasRightWall = c + 1 < GRID_WIDTH && grid[r]?.[c + 1] === 1;
          const hasDownWall = r + 1 < GRID_HEIGHT && grid[r + 1]?.[c] === 1;

          // Crisp contact line under the extruded wall skirt; the soft offset drop shadow
          // and the wall-base AO are baked into the single multiply occlusion texture.
          if (!hasDownWall) {
            this.wallShadowGfx
              .roundRect(x + 2, y + TILE_SIZE - 3, TILE_SIZE + (hasRightWall ? 0 : 3), 8, 4)
              .fill({ color: 0x010307, alpha: 0.46 });
          }

          // Beveled neon rim highlight along exposed top & left edges
          const hasUpWall = r > 0 && grid[r - 1]?.[c] === 1;
          if (!hasUpWall) {
            this.tileRimGfx
              .moveTo(x + 4, y - 6)
              .lineTo(x + TILE_SIZE - 4, y - 6)
              .stroke({ color: accentColor, width: 2.0, alpha: 0.32 });
          }
          // Glowing subtle bounce light right at wall base
          if (!hasDownWall) {
            this.tileRimGfx
              .moveTo(x + 6, y + TILE_SIZE + 2)
              .lineTo(x + TILE_SIZE - 6, y + TILE_SIZE + 2)
              .stroke({ color: accentColor, width: 1.5, alpha: 0.22 });
          }

          const sprite = new Sprite(this.textures.wall ?? Texture.EMPTY);
          sprite.anchor.set(0.5, 0.9);
          sprite.position.set(x + TILE_SIZE * 0.5, (r + 1) * TILE_SIZE);
          sprite.width = TILE_SIZE * 1.1;
          sprite.height = TILE_SIZE * 1.28;
          sprite.zIndex = (r + 1) * TILE_SIZE;
          this.ySortContainer.addChild(sprite);
          this.wallSprites.push(sprite);

          // Fake height: brighter top face, rim highlight on the lip, darker front face.
          const shade = new Sprite(this.wallShadeTexture);
          shade.anchor.set(0.5, 0.9);
          shade.position.set(x + TILE_SIZE * 0.5, (r + 1) * TILE_SIZE);
          shade.width = TILE_SIZE * 1.1;
          shade.height = TILE_SIZE * 1.28;
          shade.zIndex = (r + 1) * TILE_SIZE + 0.01;
          this.ySortContainer.addChild(shade);
          this.wallShadeSprites.push(shade);
        } else if (tile === 2) {
          const sprite = this.createCrateSprite(c, r);
          this.crateMap.set(`${c},${r}`, sprite);
        } else if (tile === 3) {
          const cx = x + TILE_SIZE * 0.5;
          const cy = y + TILE_SIZE * 0.5;
          const sprite = new Sprite(this.textures.bush ?? Texture.EMPTY);
          sprite.anchor.set(0.5, 0.88);
          sprite.position.set(cx, (r + 1) * TILE_SIZE - 2);
          sprite.width = TILE_SIZE * 1.24;
          sprite.height = TILE_SIZE * 1.24;
          sprite.zIndex = (r + 1) * TILE_SIZE - 2;
          this.ySortContainer.addChild(sprite);
          this.bushEntries.push({
            col: c,
            row: r,
            cx,
            cy,
            sprite,
            phase: c * 0.7 + r * 0.45,
            alpha: 1,
          });
        }
      }
    }

    this.builtGridHash = this.computeGridSignature(this.mapId, grid);
  }

  public addLightPool(x: number, y: number, radius: number, color: number, alpha: number): void {
    if (this.quality === 'low' || this.lightPoolCursor >= this.lightPoolSprites.length) return;
    const spr = this.lightPoolSprites[this.lightPoolCursor++];
    spr.visible = true;
    spr.position.set(x, y);
    spr.width = radius * 2;
    spr.height = radius * 1.55; // 2.5D elliptical ground projection
    spr.tint = color;
    spr.alpha = alpha;
  }

  public beginLightPools(): void {
    this.lightPoolCursor = 0;
  }

  public endLightPools(): void {
    this.hideUnusedLightPools(this.lightPoolCursor);
  }

  private hideUnusedLightPools(fromIndex: number): void {
    for (let i = fromIndex; i < this.lightPoolSprites.length; i++) {
      if (this.lightPoolSprites[i].visible) {
        this.lightPoolSprites[i].visible = false;
      }
    }
  }

  public update(
    grid: TileType[][],
    brawlers: BrawlerState[],
    cores: CorePickup[],
    viewerTeam: TeamId,
    elapsed: number,
    dt: number,
    onCrateDestroyed?: (x: number, y: number) => void,
    crateRespawns?: CrateRespawnEntry[],
    crateHp?: number[][],
    mode: GameMode = 'core_grab',
    jumpPads: JumpPadState[] = [],
    overchargeNodes: OverchargeNodeState[] = [],
    controlZone: ControlZoneState | null = null,
    supplyDrops: SupplyDropState[] = []
  ): void {
    if (!this.floorTiling) {
      this.rebuildStaticTiles(grid);
    } else if (this.crateMap.size === 0 && this.wallSprites.length === 0) {
      const sig = this.computeGridSignature(this.mapId, grid);
      if (sig !== this.builtGridHash) {
        this.rebuildStaticTiles(grid);
      }
    }

    // Slow drifting ground haze (two cheap tiled layers worth of motion from one sprite).
    if (this.fogTiling) {
      this.fogTiling.tilePosition.set(elapsed * FOG_DRIFT_X, elapsed * FOG_DRIFT_Y);
    }

    const theme = MAPS[this.mapId].theme;
    const crateGlowColor = parseHex(theme.crateGlow, 0xfbbf24);
    const bushGlowColor = parseHex(theme.bushGlow, 0x22f59a);
    const coreColor = parseHex(theme.coreGlow, 0xc084fc);
    const accentColor = parseHex(theme.wallAccent, 0x22e6ff);

    // Sync destructible crates, 2.5D directional shadows, and damage cracks/bars
    this.crateShadowGfx.clear();
    this.crateDamageGfx.clear();

    for (let r = 0; r < GRID_HEIGHT; r++) {
      const row = grid[r];
      if (!row) continue;
      for (let c = 0; c < GRID_WIDTH; c++) {
        const key = `${c},${r}`;
        const existing = this.crateMap.get(key);
        if (row[c] === 2) {
          const sprite = existing ?? this.createCrateSprite(c, r);
          if (!existing) {
            this.crateMap.set(key, sprite);
          }

          const x = c * TILE_SIZE;
          const y = r * TILE_SIZE;

          // Directional 2.5D cast shadow beneath crate (layered for a soft edge).
          this.crateShadowGfx
            .roundRect(x - 2, y + 2, TILE_SIZE + 14, TILE_SIZE + 12, 12)
            .fill({ color: 0x02040a, alpha: 0.18 })
            .roundRect(x + 3, y + 6, TILE_SIZE + 5, TILE_SIZE + 4, 7)
            .fill({ color: 0x02040a, alpha: 0.3 })
            .roundRect(x + 2, y + TILE_SIZE - 4, TILE_SIZE + 2, 9, 4)
            .fill({ color: 0x010307, alpha: 0.52 });

          // Crate damage visual feedback (tint, neon cracks, slim damage bar)
          const hp = crateHp?.[r]?.[c];
          if (hp !== undefined && hp > 0) {
            if (hp > this.maxObservedCrateHp) {
              this.maxObservedCrateHp = hp;
            }
            if (hp < this.maxObservedCrateHp) {
              const pct = clamp(hp / this.maxObservedCrateHp, 0, 1);
              sprite.tint = pct < 0.4 ? 0xff7052 : 0xffb38a;

              const cx = x + TILE_SIZE * 0.5;
              const cy = y + TILE_SIZE * 0.45;
              this.crateDamageGfx
                .moveTo(cx - 8, cy - 6)
                .lineTo(cx - 1, cy)
                .lineTo(cx - 5, cy + 7)
                .moveTo(cx + 2, cy - 2)
                .lineTo(cx + 9, cy + 5)
                .stroke({ color: 0xffedd5, width: 1.6, alpha: 0.78 * (1 - pct * 0.45) });

              const barW = TILE_SIZE - 10;
              const bx = x + 5;
              const by = y - 7;
              this.crateDamageGfx
                .roundRect(bx - 1, by - 1, barW + 2, 5, 2)
                .fill({ color: 0x05080f, alpha: 0.9 })
                .roundRect(bx, by, Math.max(2, barW * pct), 3, 1.5)
                .fill({ color: crateGlowColor, alpha: 0.95 });
            } else {
              sprite.tint = 0xffffff;
            }
          } else {
            sprite.tint = 0xffffff;
          }
        } else if (existing) {
          existing.removeFromParent();
          existing.destroy();
          this.crateMap.delete(key);
          if (onCrateDestroyed) {
            const pos = tileToWorldCenter(c, r);
            onCrateDestroyed(pos.x, pos.y);
          }
        }
      }
    }

    // Crate Respawn Telegraph (pulsing holographic ghost outline in final 1.5s)
    this.updateCrateRespawnTelegraphs(crateRespawns, crateGlowColor, accentColor, elapsed);

    // Central pedestal & mode-aware objective rendering
    const coreCenter = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.4);
    this.coreAura.clear();

    if (this.pedestalSprite) {
      this.pedestalSprite.alpha = mode === 'core_grab' ? 1.0 : mode === 'control' ? 0.55 : 0.72;
    }

    if (mode === 'core_grab') {
      this.coreAura
        .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (0.72 + pulse * 0.16))
        .fill({ color: coreColor, alpha: 0.17 + pulse * 0.12 })
        .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (0.96 + pulse * 0.22))
        .stroke({ color: coreColor, width: 2.3, alpha: 0.36 + pulse * 0.26 });
      this.addLightPool(coreCenter.x, coreCenter.y, TILE_SIZE * 2.1, coreColor, 0.24 + pulse * 0.1);
    } else if (mode === 'horde') {
      // Subtle toxic cyber-infection center beacon in Horde mode
      this.coreAura
        .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (0.78 + pulse * 0.14))
        .fill({ color: 0x22c55e, alpha: 0.1 + pulse * 0.08 })
        .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (1.05 + pulse * 0.16))
        .stroke({ color: 0xef4444, width: 1.8, alpha: 0.26 + pulse * 0.2 });
      this.addLightPool(coreCenter.x, coreCenter.y, TILE_SIZE * 2.3, 0x22c55e, 0.16 + pulse * 0.06);
    }

    // Jump Pads, Overcharge Nodes, Supply Drops, and Cyber Control Zone
    let playerX = -9999;
    let playerY = -9999;
    for (let i = 0; i < brawlers.length; i++) {
      if (brawlers[i].isPlayer && brawlers[i].alive) {
        playerX = brawlers[i].x;
        playerY = brawlers[i].y;
        break;
      }
    }
    this.drawObjectives(
      jumpPads,
      overchargeNodes,
      controlZone,
      supplyDrops,
      mode,
      elapsed,
      playerX,
      playerY
    );

    // Bush translucency + soft additive glow halos under bushes
    const revealDistSq = (TILE_SIZE * 1.25) ** 2;
    const fadeLerp = Math.min(1, dt * 10);
    this.bushGlowGfx.clear();
    const showBushGlow = this.quality !== 'low';

    for (let i = 0; i < this.bushEntries.length; i++) {
      const b = this.bushEntries[i];
      let allyInside = false;
      for (let j = 0; j < brawlers.length; j++) {
        const unit = brawlers[j];
        if (!unit.alive || unit.team !== viewerTeam) continue;
        const dx = unit.x - b.cx;
        const dy = unit.y - b.cy;
        if (dx * dx + dy * dy <= revealDistSq) {
          allyInside = true;
          break;
        }
      }
      const targetAlpha = allyInside ? 0.36 : 1.0;
      b.alpha += (targetAlpha - b.alpha) * fadeLerp;
      b.sprite.alpha = b.alpha;

      const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + b.phase);
      const sway = 1 + (breath - 0.5) * 0.036;
      b.sprite.width = TILE_SIZE * 1.24 * sway;
      b.sprite.height = TILE_SIZE * 1.24 * (2 - sway * 0.99);

      if (showBushGlow) {
        this.bushGlowGfx
          .ellipse(b.cx, b.cy + 4, 24 + breath * 3, 15 + breath * 2)
          .fill({ color: bushGlowColor, alpha: (0.09 + breath * 0.06) * (allyInside ? 0.45 : 1) });
      }
    }

    // Biome-specific animated atmosphere (skipped in 'low' quality)
    if (this.quality !== 'low') {
      this.updateBiomeAtmosphere(accentColor, coreColor, bushGlowColor, mode, elapsed, dt);
    } else {
      this.ambientGfx.clear();
    }

    // Energy Core Pickups (Y-sorted with characters & walls)
    this.activeCoreIds.clear();
    for (let i = 0; i < cores.length; i++) {
      const core = cores[i];
      if (!core.active) continue;
      this.activeCoreIds.add(core.id);

      let visual = this.coreVisuals.get(core.id);
      if (!visual) {
        visual = this.createCoreVisual();
        this.coreVisuals.set(core.id, visual);
        this.ySortContainer.addChild(visual.container);
      }

      const bob = Math.sin(elapsed * 4.5 + core.bobPhase) * 4.5;
      const glowPulse = 0.5 + 0.5 * Math.sin(elapsed * 6 + core.bobPhase);

      visual.container.position.set(core.x, core.y);
      visual.container.zIndex = core.y;
      visual.sprite.position.set(0, -6 + bob);
      visual.shadow.scale.set(1 - bob * 0.025, 1 - bob * 0.025);
      if (this.textures.energyCore && visual.sprite.texture !== this.textures.energyCore) {
        visual.sprite.texture = this.textures.energyCore;
      }

      visual.glow.clear();
      visual.glow
        .circle(0, -16 + bob, 16 + glowPulse * 5)
        .fill({ color: 0x22e6ff, alpha: 0.24 + glowPulse * 0.16 })
        .circle(0, -16 + bob, 22 + glowPulse * 4)
        .stroke({ color: 0xc084fc, width: 1.6, alpha: 0.48 + glowPulse * 0.3 });

      this.addLightPool(core.x, core.y, 44 + glowPulse * 8, 0x22e6ff, 0.28 + glowPulse * 0.12);
    }

    for (const [id, visual] of this.coreVisuals.entries()) {
      if (!this.activeCoreIds.has(id)) {
        visual.container.removeFromParent();
        visual.container.destroy({ children: true });
        this.coreVisuals.delete(id);
      }
    }
  }

  private drawObjectives(
    jumpPads: JumpPadState[],
    overchargeNodes: OverchargeNodeState[],
    controlZone: ControlZoneState | null,
    supplyDrops: SupplyDropState[],
    mode: GameMode,
    elapsed: number,
    playerX: number,
    playerY: number
  ): void {
    const gg = this.objectiveGroundGfx;
    const ag = this.objectiveAdditiveGfx;
    gg.clear();
    ag.clear();

    // 1. Cyber Control (KOTH) Capture Zone
    if (mode === 'control' && controlZone) {
      const { x, y, radius, blueProgress, redProgress, controllingTeam, contested, overtime } = controlZone;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (overtime ? 10 : contested ? 8 : 3.2));

      const ringColor = overtime
        ? 0xfacc15
        : contested
          ? 0xf59e0b
          : controllingTeam === 'blue'
            ? 0x22e6ff
            : controllingTeam === 'red'
              ? 0xff3b5c
              : 0x94a3b8;

      // Dark tech floor pad + translucent tinted zone fill
      gg.circle(x, y, radius)
        .fill({ color: 0x060b16, alpha: 0.34 })
        .circle(x, y, radius)
        .stroke({ color: 0x1e293b, width: 4, alpha: 0.75 });

      ag.circle(x, y, radius)
        .fill({ color: ringColor, alpha: (contested || overtime ? 0.14 : 0.08) + pulse * 0.06 })
        .circle(x, y, radius * 0.72)
        .stroke({ color: ringColor, width: 1.4, alpha: 0.25 + pulse * 0.15 });

      // Animated progress rings (strictly moveTo-anchored arcs!)
      const blueFrac = clamp(blueProgress / 100, 0, 1);
      const redFrac = clamp(redProgress / 100, 0, 1);
      const startTop = -Math.PI * 0.5;

      if (blueFrac > 0.005) {
        strokeArc(ag, x, y, radius + 3, startTop, startTop + Math.PI * 2 * blueFrac, {
          color: 0x22e6ff,
          width: 5.5,
          alpha: 0.92,
          cap: 'round',
        });
      }
      if (redFrac > 0.005) {
        strokeArc(
          ag,
          x,
          y,
          radius - 4,
          startTop,
          startTop - Math.PI * 2 * redFrac,
          {
            color: 0xff3b5c,
            width: 5.0,
            alpha: 0.9,
            cap: 'round',
          },
          true
        );
      }

      // Rotating outer tactical brackets
      const rot = elapsed * (contested ? 1.6 : 0.55);
      for (let k = 0; k < 4; k++) {
        const a0 = rot + (k * Math.PI) / 2;
        strokeArc(ag, x, y, radius + 9 + pulse * 2.5, a0 - 0.24, a0 + 0.24, {
          color: ringColor,
          width: 2.6,
          alpha: 0.72 + pulse * 0.24,
          cap: 'round',
        });
      }

      // Contested / Overtime expanding shockwave pulse inside ring
      if (contested || overtime) {
        const waveT = (elapsed * (overtime ? 1.7 : 1.1)) % 1;
        ag.circle(x, y, radius * (0.25 + waveT * 0.78))
          .stroke({
            color: overtime ? 0xfef08a : 0xfbbf24,
            width: 3 * (1 - waveT) + 1,
            alpha: (1 - waveT) * 0.85,
          });
      }

      this.addLightPool(x, y, radius * 1.15, ringColor, 0.22 + pulse * 0.1);
    }

    // 2. Jump Pads (diegetic sequential chevron recharge + local landing cue when player is near)
    const nearPadDistSq = (TILE_SIZE * 4.5) ** 2;
    for (let i = 0; i < jumpPads.length; i++) {
      const pad = jumpPads[i];
      const ready = pad.cooldown <= 0.02;
      const pct = ready ? 1 : clamp(1 - pad.cooldown / Math.max(0.1, pad.maxCooldown), 0, 1);
      const r = Math.max(18, pad.radius || 22);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2 + i * 1.3);
      const padColor = ready ? 0x22e6ff : 0x38bdf8;

      // Armored octagonal launch plate
      gg.circle(pad.x, pad.y, r + 3)
        .fill({ color: 0x091120, alpha: 0.9 })
        .circle(pad.x, pad.y, r + 3)
        .stroke({ color: 0x020617, width: 2.5, alpha: 0.95 })
        .circle(pad.x, pad.y, r - 2)
        .fill({ color: 0x111c33, alpha: 0.95 });

      // Glowing outer energy rim + rising inner recharge fill
      ag.circle(pad.x, pad.y, r).stroke({
        color: padColor,
        width: ready ? 2.4 : 1.5,
        alpha: ready ? 0.78 + pulse * 0.2 : 0.22 + pct * 0.35,
      });

      const cosA = Math.cos(pad.angle);
      const sinA = Math.sin(pad.angle);
      const nx = -sinA;
      const ny = cosA;

      if (ready) {
        // 3 animated scrolling directional chevrons along launch angle
        const cycle = (elapsed * 2.2) % 1;
        for (let k = 0; k < 3; k++) {
          const t = (cycle + k / 3) % 1;
          const dist = -10 + t * 22;
          const cx = pad.x + cosA * dist;
          const cy = pad.y + sinA * dist;
          const chevAlpha = Math.sin(t * Math.PI) * 0.95;
          const wing = 8.5;
          const back = 5.5;
          ag.moveTo(cx - cosA * back + nx * wing, cy - sinA * back + ny * wing)
            .lineTo(cx, cy)
            .lineTo(cx - cosA * back - nx * wing, cy - sinA * back - ny * wing)
            .stroke({ color: 0x67e8f9, width: 2.6, alpha: chevAlpha, cap: 'round' });
        }

        // Only show landing target cue subtly when the human player is near this pad
        const dxp = playerX - pad.x;
        const dyp = playerY - pad.y;
        if (dxp * dxp + dyp * dyp <= nearPadDistSq) {
          ag.circle(pad.targetX, pad.targetY, 13).stroke({
            color: 0x22e6ff,
            width: 1.5,
            alpha: 0.26 + pulse * 0.14,
          });
          for (let s = 1; s <= 3; s++) {
            const frac = s / 4;
            ag.circle(
              pad.x + (pad.targetX - pad.x) * frac,
              pad.y + (pad.targetY - pad.y) * frac,
              2
            ).fill({ color: 0x38bdf8, alpha: 0.28 });
          }
        }

        this.addLightPool(pad.x, pad.y, 44 + pulse * 6, 0x22e6ff, 0.24 + pulse * 0.08);
      } else {
        // Diegetic recharge: rising inner cyan core + 3 sequential chevrons lighting bottom-to-top
        ag.circle(pad.x, pad.y, Math.max(3, (r - 5) * pct)).fill({
          color: 0x22e6ff,
          alpha: 0.08 + pct * 0.14,
        });
        for (let k = 0; k < 3; k++) {
          const dist = -8 + k * 8;
          const cx = pad.x + cosA * dist;
          const cy = pad.y + sinA * dist;
          const fillFrac = clamp((pct - k / 3) * 3, 0, 1);
          const lit = fillFrac > 0.05;
          const wing = 8.0;
          const back = 5.0;
          ag.moveTo(cx - cosA * back + nx * wing, cy - sinA * back + ny * wing)
            .lineTo(cx, cy)
            .lineTo(cx - cosA * back - nx * wing, cy - sinA * back - ny * wing)
            .stroke({
              color: lit ? 0x67e8f9 : 0x334155,
              width: lit ? 2.4 : 1.6,
              alpha: lit ? 0.28 + fillFrac * 0.65 : 0.35,
              cap: 'round',
            });
        }
      }

      // Dramatic launch trigger burst pulse
      if (pad.triggerPulse > 0.02) {
        const inv = pad.triggerPulse;
        const burstR = r + (1 - inv) * 32;
        ag.circle(pad.x, pad.y, burstR)
          .stroke({ color: 0xe0f2fe, width: 4 * inv + 1, alpha: 0.95 * inv });
      }
    }

    // 3. Overcharge Holographic Nodes (diegetic materializing crystal instead of sweep ring)
    for (let i = 0; i < overchargeNodes.length; i++) {
      const node = overchargeNodes[i];
      const r = Math.max(16, node.radius || 20);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.8 + node.pulsePhase);

      gg.circle(node.x, node.y, r + 1)
        .fill({ color: 0x0b1020, alpha: 0.85 })
        .circle(node.x, node.y, r + 1)
        .stroke({ color: node.active ? 0xfacc15 : 0x334155, width: 2, alpha: 0.85 });

      if (node.active) {
        const bob = Math.sin(elapsed * 4.2 + node.pulsePhase) * 4;
        const ny = node.y - 10 + bob;

        ag.circle(node.x, node.y, r + 3 + pulse * 3)
          .stroke({ color: 0xfacc15, width: 2.2, alpha: 0.65 + pulse * 0.3 })
          .circle(node.x, node.y, r * 0.72)
          .fill({ color: 0xf59e0b, alpha: 0.2 + pulse * 0.1 });

        const dr = 11 + pulse * 2;
        ag.poly([node.x, ny - dr, node.x + dr * 0.78, ny, node.x, ny + dr, node.x - dr * 0.78, ny])
          .fill({ color: 0xfacc15, alpha: 0.88 })
          .poly([node.x, ny - dr, node.x + dr * 0.78, ny, node.x, ny + dr, node.x - dr * 0.78, ny])
          .stroke({ color: 0xffffff, width: 1.8, alpha: 0.95 });
        ag.poly([
          node.x + 2, ny - 6,
          node.x - 4, ny + 1,
          node.x, ny + 1,
          node.x - 2, ny + 6,
          node.x + 4, ny - 1,
          node.x, ny - 1,
        ]).fill({ color: 0xffffff, alpha: 0.98 });

        for (let k = 0; k < 3; k++) {
          const a = elapsed * 3.4 + (k * Math.PI * 2) / 3 + node.pulsePhase;
          ag.circle(node.x + Math.cos(a) * (r + 2), node.y - 6 + Math.sin(a) * 8, 2.4)
            .fill({ color: 0x38bdf8, alpha: 0.9 });
        }

        this.addLightPool(node.x, node.y, 52 + pulse * 10, 0xfacc15, 0.3 + pulse * 0.14);
      } else {
        // Diegetic recharge: smoothly materialize & grow the crystal inside pedestal 22% -> 100%
        const pct = clamp(1 - node.respawnTimer / Math.max(0.1, node.respawnDuration), 0, 1);
        const matScale = 0.22 + 0.78 * pct;
        const dr = 11 * matScale;
        const ny = node.y - 3 - pct * 6;
        const alphaMat = 0.18 + pct * 0.62;

        ag.circle(node.x, node.y, Math.max(3, r * 0.68 * pct)).fill({
          color: 0xf59e0b,
          alpha: 0.08 + pct * 0.12,
        });
        ag.poly([node.x, ny - dr, node.x + dr * 0.78, ny, node.x, ny + dr, node.x - dr * 0.78, ny])
          .fill({ color: 0xfacc15, alpha: alphaMat * 0.65 })
          .poly([node.x, ny - dr, node.x + dr * 0.78, ny, node.x, ny + dr, node.x - dr * 0.78, ny])
          .stroke({ color: 0x38bdf8, width: 1.4, alpha: alphaMat });
      }
    }

    // 4. Supply Drops: Horde Nano-Medkit / Overcharge plus the four Dead Circuit Surge drops.
    for (let i = 0; i < supplyDrops.length; i++) {
      const drop = supplyDrops[i];
      if (!drop.active) continue;
      const look = supplyDropLook(drop.kind);
      const expireBlink = drop.ttl > 0 && drop.ttl < 4 ? 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed * 20)) : 1;
      const bob = Math.sin(elapsed * 4.8 + drop.bobPhase) * 4.5;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6.5 + drop.bobPhase);
      const dy = drop.y - 10 + bob;
      const isSurge = look.surge;

      // Ground ring + soft dark shadow
      gg.ellipse(drop.x, drop.y + 3, 14, 6.5).fill({ color: 0x04070d, alpha: 0.55 * expireBlink });
      ag.circle(drop.x, drop.y, 17 + pulse * 2.5)
        .stroke({ color: look.base, width: 2, alpha: (0.6 + pulse * 0.3) * expireBlink });

      // Surge drops get a rotating ground halo so they never read as an ordinary pickup.
      if (isSurge) {
        const rot = elapsed * 2.4 + drop.bobPhase;
        for (let k = 0; k < 3; k++) {
          const a0 = rot + (k * Math.PI * 2) / 3;
          strokeArc(ag, drop.x, drop.y, 23 + pulse * 2, a0, a0 + 1.15, {
            color: look.trim,
            width: 2.2,
            alpha: 0.8 * expireBlink,
            cap: 'round',
          });
        }
      }

      // Floating Supply Crate Capsule
      gg.roundRect(drop.x - 11, dy - 11, 22, 22, 5)
        .fill({ color: 0x0a1324, alpha: 0.96 * expireBlink })
        .stroke({ color: look.base, width: 2.2, alpha: 0.95 * expireBlink });

      this.drawSupplyGlyph(ag, drop.kind, drop.x, dy, look, elapsed, expireBlink);

      ag.circle(drop.x, dy, 15 + pulse * 3).stroke({
        color: look.trim,
        width: 1.4,
        alpha: 0.55 * expireBlink,
      });

      this.addLightPool(drop.x, drop.y, 44 + pulse * 8, look.base, (0.28 + pulse * 0.1) * expireBlink);
    }
  }

  /** One glyph per drop kind: instantly readable without any text. */
  private drawSupplyGlyph(
    g: Graphics,
    kind: SupplyDropKind,
    x: number,
    y: number,
    look: SupplyDropLook,
    elapsed: number,
    alpha: number
  ): void {
    switch (kind) {
      case 'medkit':
        g.rect(x - 2.5, y - 6.5, 5, 13)
          .rect(x - 6.5, y - 2.5, 13, 5)
          .fill({ color: 0xffffff, alpha: 0.95 * alpha });
        break;
      case 'overcharge':
      case 'full_charge':
        g.poly([
          x + 2, y - 7,
          x - 5, y + 1,
          x, y + 1,
          x - 2, y + 7,
          x + 5, y - 1,
          x, y - 1,
        ]).fill({ color: look.glyph, alpha: 0.96 * alpha });
        if (kind === 'full_charge') {
          g.circle(x, y, 8.5).stroke({ color: look.trim, width: 1.5, alpha: 0.9 * alpha });
        }
        break;
      case 'double_salvage':
        // Two stacked salvage bars + a small "x2" tick.
        g.roundRect(x - 7, y - 6, 14, 4.5, 1.5)
          .roundRect(x - 7, y + 1.5, 14, 4.5, 1.5)
          .fill({ color: look.glyph, alpha: 0.95 * alpha });
        g.circle(x + 6, y - 6, 2.2).fill({ color: 0xffffff, alpha: 0.95 * alpha });
        break;
      case 'emp':
        // Expanding shock ring + core dot.
        g.circle(x, y, 3.2).fill({ color: 0xffffff, alpha: 0.96 * alpha });
        g.circle(x, y, 6.5 + Math.sin(elapsed * 9) * 1.2).stroke({
          color: look.glyph,
          width: 1.8,
          alpha: 0.92 * alpha,
        });
        break;
      case 'overclock':
        // Double chevron pointing up: "faster / hotter".
        g.moveTo(x - 5.5, y + 1)
          .lineTo(x, y - 4.5)
          .lineTo(x + 5.5, y + 1)
          .moveTo(x - 5.5, y + 6.5)
          .lineTo(x, y + 1)
          .lineTo(x + 5.5, y + 6.5)
          .stroke({ color: look.glyph, width: 2.4, alpha: 0.96 * alpha, cap: 'round' });
        break;
      default:
        break;
    }
  }

  private updateCrateRespawnTelegraphs(
    crateRespawns: CrateRespawnEntry[] | undefined,
    crateGlowColor: number,
    accentColor: number,
    elapsed: number
  ): void {
    this.respawnTelegraphGfx.clear();
    this.activeGhostKeys.clear();

    if (crateRespawns && crateRespawns.length > 0) {
      for (let i = 0; i < crateRespawns.length; i++) {
        const entry = crateRespawns[i];
        if (entry.remaining > 1.5 || entry.remaining < 0) continue;

        const key = `${entry.col},${entry.row}`;
        this.activeGhostKeys.add(key);

        const x = entry.col * TILE_SIZE;
        const y = entry.row * TILE_SIZE;
        const cx = x + TILE_SIZE * 0.5;
        const progress = clamp(1 - entry.remaining / 1.5, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 16);
        const holoColor = progress > 0.72 ? crateGlowColor : accentColor;

        let ghost = this.ghostCratePool.get(key);
        if (!ghost) {
          ghost = new Sprite(this.textures.crate ?? Texture.EMPTY);
          ghost.anchor.set(0.5, 0.9);
          ghost.position.set(cx, (entry.row + 1) * TILE_SIZE);
          ghost.width = TILE_SIZE * 1.06;
          ghost.height = TILE_SIZE * 1.2;
          ghost.zIndex = (entry.row + 1) * TILE_SIZE - 1;
          ghost.tint = 0x67e8f9;
          this.ySortContainer.addChild(ghost);
          this.ghostCratePool.set(key, ghost);
        }
        if (this.textures.crate && ghost.texture !== this.textures.crate) {
          ghost.texture = this.textures.crate;
        }
        ghost.alpha = 0.16 + progress * 0.24 + pulse * 0.08;

        const pad = 4;
        const boxW = TILE_SIZE - pad * 2;
        const fillH = Math.max(2, boxW * progress);
        const fillY = y + pad + (boxW - fillH);

        // Diegetic bottom-to-top holographic crate reconstruction (no floating progress circle)
        this.respawnTelegraphGfx
          .roundRect(x + pad, y + pad, boxW, boxW, 6)
          .stroke({ color: holoColor, width: 1.6, alpha: 0.42 + pulse * 0.2 })
          .roundRect(x + pad + 2, fillY, boxW - 4, fillH, 4)
          .fill({ color: holoColor, alpha: 0.14 + progress * 0.18 })
          .moveTo(x + pad + 2, fillY)
          .lineTo(x + TILE_SIZE - pad - 2, fillY)
          .stroke({ color: 0xe0f2fe, width: 2.2, alpha: 0.8 + pulse * 0.2 });
      }
    }

    for (const [key, ghost] of this.ghostCratePool.entries()) {
      if (!this.activeGhostKeys.has(key)) {
        ghost.removeFromParent();
        ghost.destroy();
        this.ghostCratePool.delete(key);
      }
    }
  }

  private updateBiomeAtmosphere(
    accentColor: number,
    coreColor: number,
    bushGlowColor: number,
    mode: GameMode,
    elapsed: number,
    dt: number
  ): void {
    const g = this.ambientGfx;
    g.clear();

    const count = this.quality === 'high' ? this.ambientMotes.length : Math.floor(this.ambientMotes.length * 0.45);
    const isHorde = mode === 'horde';

    for (let i = 0; i < count; i++) {
      const m = this.ambientMotes[i];

      if (this.mapId === 'foundry') {
        // Rising molten embers drifting up-right with hot flicker
        m.x += (12 + Math.sin(elapsed * 2.2 + m.phase) * 9) * dt;
        m.y += (m.vy * 1.9 - 10) * dt;
      } else if (this.mapId === 'nexus') {
        // Drifting horizontal cryo-mist wisps & ice flecks
        m.x += (18 + Math.cos(elapsed * 0.9 + m.phase) * 8) * dt;
        m.y += (Math.sin(elapsed * 1.1 + m.phase) * 6) * dt;
      } else if (this.mapId === 'void') {
        // Orbiting abyssal motes & crackle
        m.x += (m.vx * 1.2 + Math.sin(elapsed * 1.5 + m.phase) * 10) * dt;
        m.y += (m.vy * 0.7 + Math.cos(elapsed * 1.3 + m.phase) * 8) * dt;
      } else {
        // Cavern bioluminescent spores rising gently
        m.x += (m.vx + Math.sin(elapsed * 0.8 + m.phase) * 8) * dt;
        m.y += m.vy * dt;
      }

      if (m.x < 0) m.x += WORLD_WIDTH;
      else if (m.x > WORLD_WIDTH) m.x -= WORLD_WIDTH;
      if (m.y < 0) m.y += WORLD_HEIGHT;
      else if (m.y > WORLD_HEIGHT) m.y -= WORLD_HEIGHT;

      const flicker = 0.6 + 0.4 * Math.sin(elapsed * 2.8 + m.phase);

      if (isHorde && i % 3 === 0) {
        // Eerie toxic cyber-infection spore motes
        const hCol = i % 6 === 0 ? 0xef4444 : 0x22c55e;
        g.circle(m.x, m.y, m.radius * 1.4).fill({ color: hCol, alpha: m.alpha * 1.25 * flicker });
        continue;
      }

      if (this.mapId === 'foundry') {
        const col = m.colorIndex === 0 ? 0xff7b29 : 0xfde047;
        g.moveTo(m.x, m.y)
          .lineTo(m.x - 3.5, m.y + 6.5)
          .stroke({ color: col, width: m.radius * 0.9, alpha: m.alpha * 1.4 * flicker, cap: 'round' });
      } else if (this.mapId === 'nexus') {
        if (m.colorIndex === 0) {
          g.ellipse(m.x, m.y, m.radius * 6.5, m.radius * 2.2).fill({
            color: 0x38bdf8,
            alpha: m.alpha * 0.42 * flicker,
          });
        } else {
          g.circle(m.x, m.y, m.radius * 1.1).fill({ color: 0xc084fc, alpha: m.alpha * 1.15 * flicker });
        }
      } else if (this.mapId === 'void') {
        const col = m.colorIndex === 0 ? 0xfb923c : 0xc084fc;
        g.circle(m.x, m.y, m.radius * 1.1).fill({ color: col, alpha: m.alpha * 1.2 * flicker });
        // Occasional crackling void energy micro-arc
        if (this.quality === 'high' && i % 9 === 0 && flicker > 0.88) {
          const ax = m.x + Math.cos(elapsed * 7 + m.phase) * 18;
          const ay = m.y + Math.sin(elapsed * 9 + m.phase) * 18;
          const mx = (m.x + ax) * 0.5 + Math.sin(elapsed * 33 + i) * 7;
          const my = (m.y + ay) * 0.5 + Math.cos(elapsed * 29 + i) * 7;
          g.moveTo(m.x, m.y)
            .lineTo(mx, my)
            .lineTo(ax, ay)
            .stroke({ color: 0xc084fc, width: 1.4, alpha: 0.65 });
        }
      } else {
        // Cavern glowing spores
        const col = m.colorIndex === 0 ? bushGlowColor : accentColor;
        g.circle(m.x, m.y, m.radius * 1.7).fill({ color: col, alpha: m.alpha * 0.35 * flicker });
        g.circle(m.x, m.y, m.radius).fill({ color: m.colorIndex === 0 ? 0x67e8f9 : coreColor, alpha: m.alpha * 1.25 * flicker });
      }
    }
  }

  private createCoreVisual(): CoreVisual {
    const container = new Container();

    const shadow = new Sprite(this.shadowTexture);
    shadow.anchor.set(0.5);
    shadow.position.set(0, 2);
    shadow.width = 24;
    shadow.height = 11;
    shadow.alpha = 0.65;

    const glow = new Graphics();
    glow.blendMode = 'add';

    const sprite = new Sprite(this.textures.energyCore ?? Texture.EMPTY);
    sprite.anchor.set(0.5, 0.85);
    sprite.width = 36;
    sprite.height = 36;

    container.addChild(shadow, glow, sprite);
    return { container, shadow, glow, sprite };
  }

  public destroy(): void {
    this.clearBuiltTiles();
    for (const cv of this.coreVisuals.values()) {
      cv.container.destroy({ children: true });
    }
    this.coreVisuals.clear();
    for (const spr of this.lightPoolSprites) {
      spr.destroy();
    }
    this.lightPoolSprites.length = 0;
    for (const spr of this.staticPoolSprites) {
      spr.destroy();
    }
    this.staticPoolSprites.length = 0;
    if (this.fogTexture !== Texture.EMPTY) {
      this.fogTexture.destroy(true);
      this.fogTexture = Texture.EMPTY;
    }
    if (this.wallShadeTexture !== Texture.EMPTY) {
      this.wallShadeTexture.destroy(true);
      this.wallShadeTexture = Texture.EMPTY;
    }
  }
}
