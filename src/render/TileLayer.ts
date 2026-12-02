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
  CorePickup,
  CrateRespawnEntry,
  MapId,
  TeamId,
  TileType,
} from '../types';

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
  shadow: Graphics;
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

function parseHex(hex: string, fallback = 0x22e6ff): number {
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isNaN(n) ? fallback : n;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class TileLayer {
  public readonly floorContainer = new Container();
  public readonly groundFxContainer = new Container();
  private readonly ySortContainer: Container;

  private readonly floorBorder = new Graphics();
  private readonly arenaVignette = new Graphics();
  private readonly wallShadowGfx = new Graphics();
  private readonly crateShadowGfx = new Graphics();
  private readonly tileRimGfx = new Graphics();
  private readonly bushGlowGfx = new Graphics();
  private readonly coreAura = new Graphics();
  private readonly respawnTelegraphGfx = new Graphics();
  private readonly ambientGfx = new Graphics();
  private readonly crateDamageGfx = new Graphics();

  private floorTiling: TilingSprite | null = null;
  private pedestalSprite: Sprite | null = null;

  private mapId: MapId = 'cavern';
  private textures: TileTextureSet = {
    floor: null,
    wall: null,
    crate: null,
    bush: null,
    corePedestal: null,
    energyCore: null,
  };

  private wallSprites: Sprite[] = [];
  private crateMap = new Map<string, Sprite>();
  private bushEntries: BushEntry[] = [];
  private coreVisuals = new Map<string, CoreVisual>();
  private ghostCratePool = new Map<string, Sprite>();
  private builtGridHash = '';
  private maxObservedCrateHp = 2200;

  private readonly ambientMotes: AmbientMote[] = [];

  constructor(ySortContainer: Container) {
    this.ySortContainer = ySortContainer;
    this.floorContainer.label = 'TileFloorLayer';
    this.groundFxContainer.label = 'TileGroundFxLayer';

    this.bushGlowGfx.blendMode = 'add';
    this.coreAura.blendMode = 'add';
    this.respawnTelegraphGfx.blendMode = 'add';
    this.ambientGfx.blendMode = 'add';
    this.crateDamageGfx.zIndex = WORLD_HEIGHT + 12;

    this.floorContainer.addChild(this.floorBorder, this.arenaVignette);
    this.groundFxContainer.addChild(
      this.wallShadowGfx,
      this.crateShadowGfx,
      this.tileRimGfx,
      this.bushGlowGfx,
      this.coreAura,
      this.respawnTelegraphGfx,
      this.ambientGfx
    );
    this.ySortContainer.addChild(this.crateDamageGfx);

    this.initAmbientMotes();
  }

  private initAmbientMotes(): void {
    for (let i = 0; i < 36; i++) {
      this.ambientMotes.push({
        x: ((i * 197) % WORLD_WIDTH) + 12,
        y: ((i * 313) % WORLD_HEIGHT) + 12,
        vx: ((i % 5) - 2) * 5.5,
        vy: -8 - (i % 4) * 4.5,
        radius: 1.5 + (i % 3) * 0.9,
        alpha: 0.16 + (i % 4) * 0.07,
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
  }

  private applyTexturesToExisting(): void {
    if (this.floorTiling && this.textures.floor) {
      this.floorTiling.texture = this.textures.floor;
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
    sprite.height = TILE_SIZE * 1.18;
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

    // Seamless tiling floor
    const floorTex = this.textures.floor ?? Texture.EMPTY;
    this.floorTiling = new TilingSprite({
      texture: floorTex,
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
    });
    this.floorTiling.tileScale.set(1, 1);
    this.floorContainer.addChildAt(this.floorTiling, 0);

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
    this.floorBorder.stroke({ color: accentColor, width: 1, alpha: 0.065 });

    // Outer neon boundary trim
    this.floorBorder
      .rect(1, 1, WORLD_WIDTH - 2, WORLD_HEIGHT - 2)
      .stroke({ color: accentColor, width: 3, alpha: 0.52 });

    // Central core arena floor markings
    const coreCenter = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    this.floorBorder
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * 2.2)
      .stroke({ color: coreGlowColor, width: 2, alpha: 0.25 });
    this.floorBorder
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * 1.18)
      .stroke({ color: coreGlowColor, width: 1.5, alpha: 0.36 });

    // Subtle dark arena edge vignette + out-of-bounds darkness frame
    this.arenaVignette.clear();
    const pad = 420;
    this.arenaVignette
      .rect(-pad, -pad, WORLD_WIDTH + pad * 2, pad)
      .rect(-pad, WORLD_HEIGHT, WORLD_WIDTH + pad * 2, pad)
      .rect(-pad, 0, pad, WORLD_HEIGHT)
      .rect(WORLD_WIDTH, 0, pad, WORLD_HEIGHT)
      .fill({ color: ambientColor, alpha: 0.88 });

    const bands: readonly [number, number][] = [
      [18, 0.34],
      [42, 0.2],
      [76, 0.1],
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

    // Wall ground drop-shadows & crisp top-rim highlights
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
          // Soft ground drop-shadow offset down-right beneath wall
          this.wallShadowGfx
            .roundRect(x + 3, y + 7, TILE_SIZE + 3, TILE_SIZE + 2, 8)
            .fill({ color: 0x020409, alpha: 0.48 });

          // Crisp subtle neon rim highlight along wall base/top edge
          this.tileRimGfx
            .moveTo(x + 4, y - 5)
            .lineTo(x + TILE_SIZE - 4, y - 5)
            .stroke({ color: accentColor, width: 1.4, alpha: 0.22 });

          const sprite = new Sprite(this.textures.wall ?? Texture.EMPTY);
          sprite.anchor.set(0.5, 0.9);
          sprite.position.set(x + TILE_SIZE * 0.5, (r + 1) * TILE_SIZE);
          sprite.width = TILE_SIZE * 1.1;
          sprite.height = TILE_SIZE * 1.26;
          sprite.zIndex = (r + 1) * TILE_SIZE;
          this.ySortContainer.addChild(sprite);
          this.wallSprites.push(sprite);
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

  public update(
    grid: TileType[][],
    brawlers: BrawlerState[],
    cores: CorePickup[],
    viewerTeam: TeamId,
    elapsed: number,
    dt: number,
    onCrateDestroyed?: (x: number, y: number) => void,
    crateRespawns?: CrateRespawnEntry[],
    crateHp?: number[][]
  ): void {
    if (!this.floorTiling) {
      this.rebuildStaticTiles(grid);
    } else if (this.crateMap.size === 0 && this.wallSprites.length === 0) {
      const sig = this.computeGridSignature(this.mapId, grid);
      if (sig !== this.builtGridHash) {
        this.rebuildStaticTiles(grid);
      }
    }

    const theme = MAPS[this.mapId].theme;
    const crateGlowColor = parseHex(theme.crateGlow, 0xfbbf24);
    const bushGlowColor = parseHex(theme.bushGlow, 0x22f59a);
    const coreColor = parseHex(theme.coreGlow, 0xc084fc);
    const accentColor = parseHex(theme.wallAccent, 0x22e6ff);

    // Sync destructible crates, crate drop-shadows, and crate damage feedback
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
          // Soft 2.5D ground shadow beneath crate
          this.crateShadowGfx
            .roundRect(x + 4, y + 8, TILE_SIZE, TILE_SIZE - 2, 7)
            .fill({ color: 0x020409, alpha: 0.44 });

          // Crate damage visual feedback (tint, cracks, slim damage bar)
          const hp = crateHp?.[r]?.[c];
          if (hp !== undefined && hp > 0) {
            if (hp > this.maxObservedCrateHp) {
              this.maxObservedCrateHp = hp;
            }
            if (hp < this.maxObservedCrateHp) {
              const pct = clamp(hp / this.maxObservedCrateHp, 0, 1);
              sprite.tint = pct < 0.4 ? 0xff7052 : 0xffb38a;

              // Crack lines across damaged crate face
              const cx = x + TILE_SIZE * 0.5;
              const cy = y + TILE_SIZE * 0.45;
              this.crateDamageGfx
                .moveTo(cx - 8, cy - 6)
                .lineTo(cx - 1, cy)
                .lineTo(cx - 5, cy + 7)
                .moveTo(cx + 2, cy - 2)
                .lineTo(cx + 9, cy + 5)
                .stroke({ color: 0xffedd5, width: 1.5, alpha: 0.72 * (1 - pct * 0.5) });

              // Slim crate HP bar at top edge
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

    // Animate central core pedestal pulse
    const coreCenter = tileToWorldCenter(CENTRAL_CORE_TILE.x, CENTRAL_CORE_TILE.y);
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.4);
    this.coreAura.clear();
    this.coreAura
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (0.72 + pulse * 0.16))
      .fill({ color: coreColor, alpha: 0.16 + pulse * 0.11 })
      .circle(coreCenter.x, coreCenter.y, TILE_SIZE * (0.94 + pulse * 0.2))
      .stroke({ color: coreColor, width: 2.2, alpha: 0.34 + pulse * 0.25 });

    // Bush translucency + soft additive glow halos under bushes
    const revealDistSq = (TILE_SIZE * 1.25) ** 2;
    const fadeLerp = Math.min(1, dt * 10);
    this.bushGlowGfx.clear();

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
      const targetAlpha = allyInside ? 0.38 : 1.0;
      b.alpha += (targetAlpha - b.alpha) * fadeLerp;
      b.sprite.alpha = b.alpha;

      // Subtle bio-luminescent breathing scale & soft ground halo
      const breath = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + b.phase);
      const sway = 1 + (breath - 0.5) * 0.036;
      b.sprite.width = TILE_SIZE * 1.24 * sway;
      b.sprite.height = TILE_SIZE * 1.24 * (2 - sway * 0.99);

      this.bushGlowGfx
        .ellipse(b.cx, b.cy + 4, 24 + breath * 3, 15 + breath * 2)
        .fill({ color: bushGlowColor, alpha: (0.08 + breath * 0.05) * (allyInside ? 0.5 : 1) });
    }

    // Ambient floating theme particles
    this.updateAmbientMotes(accentColor, coreColor, elapsed, dt);

    // Energy Core Pickups (Y-sorted with characters & walls)
    const activeCoreIds = new Set<string>();
    for (let i = 0; i < cores.length; i++) {
      const core = cores[i];
      if (!core.active) continue;
      activeCoreIds.add(core.id);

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
      if (this.textures.energyCore && visual.sprite.texture !== this.textures.energyCore) {
        visual.sprite.texture = this.textures.energyCore;
      }

      visual.glow.clear();
      visual.glow
        .circle(0, -16 + bob, 16 + glowPulse * 5)
        .fill({ color: 0x22e6ff, alpha: 0.22 + glowPulse * 0.16 })
        .circle(0, -16 + bob, 22 + glowPulse * 4)
        .stroke({ color: 0xc084fc, width: 1.5, alpha: 0.45 + glowPulse * 0.3 });
    }

    for (const [id, visual] of this.coreVisuals.entries()) {
      if (!activeCoreIds.has(id)) {
        visual.container.removeFromParent();
        visual.container.destroy({ children: true });
        this.coreVisuals.delete(id);
      }
    }
  }

  private updateCrateRespawnTelegraphs(
    crateRespawns: CrateRespawnEntry[] | undefined,
    crateGlowColor: number,
    accentColor: number,
    elapsed: number
  ): void {
    this.respawnTelegraphGfx.clear();
    const activeGhostKeys = new Set<string>();

    if (crateRespawns && crateRespawns.length > 0) {
      for (let i = 0; i < crateRespawns.length; i++) {
        const entry = crateRespawns[i];
        if (entry.remaining > 1.5 || entry.remaining < 0) continue;

        const key = `${entry.col},${entry.row}`;
        activeGhostKeys.add(key);

        const x = entry.col * TILE_SIZE;
        const y = entry.row * TILE_SIZE;
        const cx = x + TILE_SIZE * 0.5;
        const cy = y + TILE_SIZE * 0.5;
        const progress = clamp(1 - entry.remaining / 1.5, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 16);
        const holoColor = progress > 0.72 ? crateGlowColor : accentColor;

        // Holographic ghost crate sprite
        let ghost = this.ghostCratePool.get(key);
        if (!ghost) {
          ghost = new Sprite(this.textures.crate ?? Texture.EMPTY);
          ghost.anchor.set(0.5, 0.9);
          ghost.position.set(cx, (entry.row + 1) * TILE_SIZE);
          ghost.width = TILE_SIZE * 1.06;
          ghost.height = TILE_SIZE * 1.18;
          ghost.zIndex = (entry.row + 1) * TILE_SIZE - 1;
          ghost.tint = 0x67e8f9;
          this.ySortContainer.addChild(ghost);
          this.ghostCratePool.set(key, ghost);
        }
        if (this.textures.crate && ghost.texture !== this.textures.crate) {
          ghost.texture = this.textures.crate;
        }
        ghost.alpha = 0.16 + progress * 0.24 + pulse * 0.08;

        // Pulsing holographic outline & countdown arc
        const pad = 4;
        const boxW = TILE_SIZE - pad * 2;
        this.respawnTelegraphGfx
          .roundRect(x + pad, y + pad, boxW, boxW, 6)
          .fill({ color: holoColor, alpha: 0.1 + pulse * 0.08 })
          .roundRect(x + pad, y + pad, boxW, boxW, 6)
          .stroke({ color: holoColor, width: 2, alpha: 0.55 + pulse * 0.35 });

        // Countdown progress ring at center
        this.respawnTelegraphGfx
          .arc(cx, cy, 12, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * progress)
          .stroke({ color: 0xffffff, width: 2.4, alpha: 0.9 });
      }
    }

    for (const [key, ghost] of this.ghostCratePool.entries()) {
      if (!activeGhostKeys.has(key)) {
        ghost.removeFromParent();
        ghost.destroy();
        this.ghostCratePool.delete(key);
      }
    }
  }

  private updateAmbientMotes(
    primaryColor: number,
    secondaryColor: number,
    elapsed: number,
    dt: number
  ): void {
    const g = this.ambientGfx;
    g.clear();

    for (let i = 0; i < this.ambientMotes.length; i++) {
      const m = this.ambientMotes[i];
      m.x += (m.vx + Math.sin(elapsed * 0.8 + m.phase) * 7) * dt;
      m.y += m.vy * dt;

      if (m.x < 0) m.x += WORLD_WIDTH;
      else if (m.x > WORLD_WIDTH) m.x -= WORLD_WIDTH;
      if (m.y < 0) m.y += WORLD_HEIGHT;
      else if (m.y > WORLD_HEIGHT) m.y -= WORLD_HEIGHT;

      const flicker = 0.65 + 0.35 * Math.sin(elapsed * 2.5 + m.phase);
      const color = m.colorIndex === 0 ? primaryColor : secondaryColor;
      g.circle(m.x, m.y, m.radius).fill({ color, alpha: m.alpha * flicker });
    }
  }

  private createCoreVisual(): CoreVisual {
    const container = new Container();

    const shadow = new Graphics();
    shadow.ellipse(0, 2, 11, 5).fill({ color: 0x04070d, alpha: 0.55 });

    const glow = new Graphics();
    glow.blendMode = 'add';

    const sprite = new Sprite(this.textures.energyCore ?? Texture.EMPTY);
    sprite.anchor.set(0.5, 0.85);
    sprite.width = 34;
    sprite.height = 34;

    container.addChild(shadow, glow, sprite);
    return { container, shadow, glow, sprite };
  }

  public destroy(): void {
    this.clearBuiltTiles();
    for (const cv of this.coreVisuals.values()) {
      cv.container.destroy({ children: true });
    }
    this.coreVisuals.clear();
  }
}
