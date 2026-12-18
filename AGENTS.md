# AGENTS.md — GXU Cyber Brawl // Neon Arena

Architecture reference for AI coding agents (Claude Code, Cursor, Codex, Copilot) working on this game.
Read this before editing. Every fact below was read from the source at the stated line numbers.

---

## What this is

A 2.5D top-down cyberpunk arena brawler. TypeScript, PixiJS v8, Vite. Browser game, no backend.

- **Renderer:** PixiJS v8 (`pixi.js`)
- **Simulation:** fixed 60 Hz deterministic engine, own object pooling + spatial hash
- **AI:** Mistreevous behaviour trees, EasyStarJS A*, Yuka steering
- **Audio:** procedural Web Audio synth (`src/audio/synth.ts`) — **zero audio asset files**, Master/SFX/Music buses + toggleable combat loop
- **PWA & Deploy:** `public/manifest.webmanifest`, `public/sw.js` (relative `./` paths), `.github/workflows/deploy-pages.yml`
- **Assets:** HD PNGs in `public/assets/` (`640x160` 4-frame quantized action sheets `sprites/*_sheet.png`, `256x256` sprites/portraits, `128x128` tiles, `192`/`512` PWA icons) + SVG icons

---

## Commands

```bash
npm install                   # first time only (or use the launcher)
npm run dev                   # Vite dev server, hot reload
npm run typecheck             # tsc --noEmit  — RUN THIS BEFORE YOU CLAIM DONE
npm test                      # node --test tests/simulation.test.mjs (simulation & mechanics suite)
npm run build                 # tsc && vite build -> dist/
npm run setup                 # launcher dependency check + install, no server
npm run launcher              # full launcher: checks + install + dev server
npm run serve:dist            # serve prebuilt dist/ without installing anything
node scripts/balance-sim.mjs  # multi-worker headless AI-vs-AI balance & CPU/heap benchmark
```

**The one-click launchers** (`PLAY GAME.bat`, `PLAY GAME.command`, `play-game.sh`) run
`scripts/launch.mjs`, which checks Node/npm, installs only when needed, then starts the server.
Students use these — keep them working when you change dependencies.

---

## Build configuration

`tsconfig.json` — **strict mode is on.** These will fail your build:

| Flag | Value | Consequence |
| :--- | :--- | :--- |
| `strict` | `true` | no implicit any, null checks required |
| `noUnusedLocals` | `true` | unused imports/variables are **errors** |
| `noUnusedParameters` | `true` | unused function params are **errors** |
| `noFallthroughCasesInSwitch` | `true` | every `case` needs `break`/`return` |
| `target` / `lib` | ES2022 + DOM | no decorators, no ES2023+ syntax |
| `moduleResolution` | `bundler` | import **without** `.js` extensions |
| `allowImportingTsExtensions` | `true` | `.ts` imports are allowed |
| `noEmit` | `true` | Vite does the building, not tsc |
| `include` | `["src"]` | **`scripts/` is NOT type-checked** |

`vite.config.ts`: `base: './'`, dev port 5173 (`strictPort: false` — it falls back to 5174+),
build `target: 'es2022'`, `outDir: 'dist'`, `assetsInlineLimit: 0`, with `manualChunks` splitting `vendor-pixi` and `vendor-ai`.

---

## Core architecture

### Simulation — `src/core/Simulation.ts`

- `export const FIXED_DT = 1 / 60;` (`Simulation.ts:49`) — the one source of truth for timestep.
- `MatchPhase = 'lobby' | 'countdown' | 'playing' | 'gameover'` (`types.ts:315`).
  - `lobby` — waiting, no simulation (`Simulation.ts:693`)
  - `countdown` — pre-match countdown, emits `countdown` events (`Simulation.ts:711-720`)
  - `playing` — active match (`Simulation.ts:726`)
  - `gameover` — set at `Simulation.ts:1582`
- `step(dt, playerInput, botInputs)` advances the world and returns `SimulationEvent[]`.
- `getSnapshot()` returns a `SimulationSnapshot` — the **only** thing the renderer reads.
  The renderer never touches simulation state directly.
- `resetToLobby()` returns to `lobby` (`Simulation.ts:500`).

### Fixed-timestep loop — `src/main.ts`

The render loop accumulates real frame time and steps the simulation in fixed `FIXED_DT`
increments, max **4 substeps** per frame (`main.ts:143-168`). `alpha` is the interpolation
fraction between the last two simulation states, passed to the renderer for smooth movement
at refresh rates other than 60 Hz.

### Types — `src/types.ts`

Key exports and their line numbers:

| Type | Line | Notes |
| :--- | :--- | :--- |
| `ClassId` | 1 | union of the 8 class ids |
| `TeamId` | 11 | `'blue' \| 'red'` |
| `MapId` | 12 | `'cavern' \| 'void' \| 'foundry' \| 'nexus'` |
| `GameMode` | union | `'core_grab' \| 'bounty' \| 'control' \| 'horde'` |
| `ZombieArchetype` | union | `'runner' \| 'spitter' \| 'brute' \| 'boss'` |
| `GraphicsQuality` | union | `'low' \| 'balanced' \| 'high'` |
| `JumpPadDef` / `JumpPadState` | interface | Arena jump pad definitions & runtime state |
| `OverchargeNodeDef` / `OverchargeNodeState` | interface | Overcharge powerup nodes |
| `ControlZoneDef` / `ControlZoneState` | interface | Cyber Control KOTH capture state |
| `HordeState` | interface | Cyber Horde PvE wave/boss/sector/augment-draft/`endless` state |
| `BrawlerState.phoenixCharges` | number | `1` in `1v1` Horde (replenished per wave); triggers lethal-hit Phoenix Core revive |
| `MatchConfig.hordeEndless` | boolean? | Enables Endless Overdrive Wave 6+ past Wave 5 |
| `HordeAugmentId` / `HordeAugmentDef` | union/interface | 6 stackable PvE augments (`overclock`, `aegis`, `vampiric`, `rapid`, `kinetics`, `capacitor`) |
| `HordeClassPerkDef` | interface | Per-class PvE Cyber-Mod metadata (`ClassDef.hordePerk`) |
| `BrawlerMatchStats` | interface | End-of-match K/D/A/DMG/HEAL/OBJ & MVP score |
| `SettingsState` | interface | Persisted under `SETTINGS_STORAGE_KEY` (`gxu_cyber_brawl_settings_v1`) |
| `BotDifficulty` | 14 | `'easy' \| 'normal' \| 'hard'` |
| `BotComp` | 15 | `'balanced' \| 'random'` |
| `TeamSize` | 16 | `1 \| 2 \| 3` |
| `TileType` | 26 | `0 \| 1 \| 2 \| 3 \| 4` |
| `ClassDef` | 51 | class stat block |
| `MatchConfig` | 305 | lobby selection payload |
| `MatchPhase` | 315 | see above |
| `MatchState` | 335 | live simulation state |
| `InputState` | 364 | per-frame input sample |
| `SimulationSnapshot` | 379 | read-only view for the renderer |
| `SimulationEvent` | 403 | one-shot events emitted by the sim |
| `ISimulationEngine` | 426 | engine interface |
| `MapDefinition` | 448 | map grid + theme |

`MatchConfig` (`types.ts:305-313`):
```ts
{ playerClassId: ClassId; teamSize: TeamSize; mapId: MapId;
  mode: GameMode; difficulty: BotDifficulty; botComp: BotComp; playerName?: string }
```

`SimulationEvent` (`src/types.ts`) — `type` includes:
`'melee' | 'laser' | 'bomb' | 'hit' | 'heal' | 'flash' | 'super' | 'corePickup' | 'countdown' | 'kill' | 'crateBreak' | 'crate_respawn' | 'gadget' | 'jumpPad' | 'overcharge' | 'controlCapture' | 'multikill' | 'hitstop' | 'waveStart' | 'waveClear' | 'bossSpawn' | 'bossSlam' | 'supplyPickup' | 'hyperSurge' | 'bountyClaimed' | 'augmentPick' | 'chainLightning' | 'thorns' | 'phoenixRevive' | 'victory' | 'defeat'`
plus optional `x`, `y`, `targetX`, `targetY`, `classId`, `team`, `value`, `label`, `brawlerId`.

### Maps — `src/data/maps.ts`

- `TILE_SIZE = 48`, `GRID_WIDTH = 21`, `GRID_HEIGHT = 33` (`maps.ts:3-5`)
- `WORLD_WIDTH = 1008`, `WORLD_HEIGHT = 1584` px (`maps.ts:6-7`)
- `RED_SPAWNS` / `BLUE_SPAWNS` (`maps.ts:9`, `maps.ts:15`), `CENTRAL_CORE_TILE = {x:10, y:16}` (`maps.ts:21`)
- `MAPS: Record<MapId, MapDefinition>` (`maps.ts:311`)
- `MAP_ORDER: MapId[] = ['cavern', 'void', 'foundry', 'nexus']` (`maps.ts:422`)
- Grids are built by `buildSymmetricGrid(...)` (`maps.ts:29-35`) — every map is drawn as a
  quadrant and mirrored, so keep new maps symmetric. The grid starts filled with `0`
  (floor) and walls are painted on top.
- `TileType` is a **numeric union `0|1|2|3|4`** (`types.ts:26`), documented at `types.ts:20-24`:
  - `0` walkable floor
  - `1` indestructible wall — blocks movement and non-lobbed projectiles
  - `2` destructible crate — blocks movement, breakable, has HP, respawns
  - `3` hiding bush — walkable, grants stealth until the unit fires / is damaged / is revealed
  - `4` central objective core spawner tile
- Crate state lives on the snapshot: `crateHp: number[][]` (`types.ts:349`) and
  `crateRespawns: CrateRespawnEntry[]` (`types.ts:350`).

### Object pool — `src/core/Pool.ts`

`ObjectPool<T>` (`Pool.ts:11`) — `acquire()` (`Pool.ts:39`), `releaseAt(index)` (`Pool.ts:57`),
`release(item)` (`Pool.ts:73`), `releaseAll()` (`Pool.ts:83`), `count`/`capacity` getters,
`getStats(): PoolStats` (`Pool.ts:99`). `active: T[]` (`Pool.ts:12`) is the live list.
The simulation pools projectiles, particles, zones, popups and damage numbers — reuse them
rather than allocating per frame.

### Spatial hash — `src/core/SpatialGrid.ts`

`SpatialGrid` (`SpatialGrid.ts:8`) indexes **`BrawlerState`** entities only.
`insert(brawler)` (`SpatialGrid.ts:51`), `rebuild(brawlers)` (`SpatialGrid.ts:63`),
`queryRadius(...)` (`SpatialGrid.ts:77`), `hasEnemyWithin(...)` (`SpatialGrid.ts:114`),
`findNearestEnemy(...)` (`SpatialGrid.ts:147`), `clear()` (`SpatialGrid.ts:32`).
`cols`, `rows`, `cellSize` are public. Call `rebuild()` after entities move.

### Class abilities — `src/entities/ClassAbilities.ts`

Exported API:
- `AbilityContext` (`ClassAbilities.ts:20`) — the context passed to every ability.
- `executeAutoAttack(...)` (`ClassAbilities.ts:180`) — the primary attack.
- `executeSuperAbility(...)` (`ClassAbilities.ts:722`) — the super ability.
- `pickRandomJesterMode(): JesterMode` (`ClassAbilities.ts:108`)
- `triggerJesterCyberBox(...)` (`ClassAbilities.ts:1104`)

Abilities are free functions operating on the simulation, dispatched per class — not methods
on the class definition.

### Rendering — `src/render/Renderer.ts`

- PixiJS **v8** API: `Application` is constructed but `init()` is **async** —
  `public async init(container: HTMLElement): Promise<void>` (`Renderer.ts:156`).
  `main.ts` awaits it (`rendererReady`) before starting a match.
- `public async ensureAssetsLoaded(): Promise<void>` (`Renderer.ts:213`) — awaited before match start.
- `render(snapshot, alpha, input?, dtSec?, poolCounts?, crateHp?)` (`Renderer.ts:394`)
  - `snapshot: SimulationSnapshot` — the world state
  - `alpha: number` — interpolation factor between sim steps
  - `input?: InputState` — for aim preview
  - `dtSec?: number` — frame delta
  - `poolCounts?` — debug overlay pool stats
  - `crateHp?: number[][]` — per-tile crate HP for the destructible-crate overlay
- Layer objects: `tileLayer`, `entityLayer`, `aimIndicator`, `vfxLayer`, `debugOverlay`
  (`Renderer.ts:85-89`), plus `worldContainer` and `ySortLayer` (Y-sorted depth).
- `pushEvents(events)` (`Renderer.ts:310`) — the sim's events drive VFX.
- `screenToWorld(sx, sy)` (`Renderer.ts:387`) — used by input to convert mouse to world.
- `setMap(mapId, grid?)` (`Renderer.ts:290`) — swaps tiles and theme.
- `addTrauma(amount)` (`Renderer.ts:341`) — screen-shake trauma accumulator.
- **PixiJS v8 `Graphics.arc()` rule:** Always call `g.moveTo(cx + Math.cos(start) * r, cy + Math.sin(start) * r)` (or use `strokeArc(...)`) before `.arc(...)` so Pixi never draws stray lines from the previous subpath endpoint.

### UI — `src/ui/` (`Lobby.ts`, `AbilityPreview.ts`, `Hud.ts`, `SettingsModal.ts`, `Minimap.ts`, `uiState.ts`, `tooltip.ts`)

- `Lobby` takes `initialConfig?: Partial<MatchConfig>` and `onPlay: (config: MatchConfig) => void`. Supports 4 modes, `STANDARD (5 WAVES)` / `ENDLESS (WAVE 6+)` Horde toggle, map feature badges, 1-click PWA install (`beforeinstallprompt` + iOS hint), career pill, PvE Cyber-Mod card & Mastery progress (`0/8`, `RECRUIT`–`CYBER LEGEND`, Best Endless Wave), embedded Canvas 2D `AbilityPreview` (48 scenarios, paused on match start), and `SettingsModal`.
- `Hud` receives `onPauseToggle`, `onResume`, `onPlayAgain`, `onBackToLobby` callbacks. Renders mode-aware scoreboard (Core Grab, Star-Bounty, Cyber Control %, Cyber Horde Stage/Sector Stabilization/Phoenix Core pill/Cyber-Mod badge/Augments/Draft/Boss HP bar), ~16 Hz `TacticalMinimap`, kill-feed icons, multikill/event/Phoenix Reboot callouts, Pause + Settings, and MVP/Career/Mastery post-match screen. Avoid `backdrop-filter` on active in-match HUD overlays and dirty-check DOM writes for 60 FPS on software/integrated GPUs.
- Both `Lobby` and `Hud` expose `applySettings(settings: SettingsState)` and emit `gxu:settings-changed` via `uiState.ts` so `main.ts` keeps synth, renderer, and UI synchronized.
- `main.ts` owns the match lifecycle: `startMatch(config)` awaits asset load, then `sim.startMatch(config)` + `botManager.reset(sim)`.

### Input — `src/input/InputManager.ts`

- `InputManagerOptions` (`InputManager.ts:9`): `rootElement`, `getCanvasElement`, `screenToWorld`,
  `onToggleDebug`, `onTogglePause`.
- `sample(playerWorldPos: Vec2 | null, consumeEdges = true): InputState` (`InputManager.ts:294`)
  - `consumeEdges` false = read continuous state without eating one-shot triggers.
    `main.ts:170` calls it that way when no simulation step ran, so a click is never dropped.
- `InputState` (`types.ts:364`): `moveX`, `moveY`, `aimX`, `aimY`, `aimAngle`, `isAiming`,
  `attackPressed`, `attackJustPressed`, `superPressed`, `superJustPressed`, `flashJustPressed`,
  `autoAim`.
- `bindAbilityPads(pads)` — wires the on-screen mobile ability buttons.

### Audio — `src/audio/synth.ts`

- `export const synth = new CyberSynthAudio()` — module-level singleton with Master/SFX/Music gain buses + `DynamicsCompressorNode`, `StereoPannerNode` positional panning (`playAt`), combo pitch escalation, and `onended` disconnect cleanup on all audio nodes.
- `play(sound: SynthSoundId, pan?, gainScale?)` / `playAt(sound, worldX?, worldY?)` — plays layered procedural SFX (`melee`, `laser`, `bomb`, `hit`, `heal`, `flash`, `super`, `corePickup`, `jumpPad`, `overcharge`, `controlCapture`, `multikill`, `waveStart`, `waveClear`, `bossSpawn`, `bossSlam`, `supplyPickup`, `hyperSurge`, `bountyClaimed`, `augmentPick`, `chainLightning`, `thorns`, `phoenixRevive`, `kill`, `crateBreak`, `gadget`, `uiClick`, `uiHover`, `countdown`, `victory`, `defeat`).
- `applySettings(settings)`, `setListenerPos(x, y)`, `setMusicTension(highTension)`, and `setMusicPlaying(playing)` control volume/mute and the adaptive procedural dark-synth combat music loop.
- `unlock()` must be called from a user gesture (browser autoplay policy).

### AI — `src/ai/`

- `BehaviorTree.ts` — Mistreevous behaviour trees driving bot decisions.
- `BotManager.ts` — owns bots, produces the `botInputs` array consumed by `sim.step()`.
- `Pathfinder.ts` — EasyStarJS A*; the bot manager is notified when crates break/restore so
  paths stay valid (`main.ts:73-78` calls `botManager.notifyCrateDestroyed/Restored`).
- `Steering.ts` — Yuka steering behaviours.
- `BotManager.update(sim, FIXED_DT)` is called once per simulation step (`main.ts:159`).

---

## Registration points — read this before adding a class or a map

### Adding a new playable class

1. `src/types.ts` — add the id to the `ClassId` union (line 1).
2. `src/data/classes.ts` — add the id to `CLASS_ORDER` (line 3) and the stat block to
   `CLASSES: Record<ClassId, ClassDef>` (line 14). **Both**, or TypeScript will not complain
   but the lobby will not list the class.
3. `src/entities/ClassAbilities.ts` — implement its primary attack and super ability.
4. `src/ai/BehaviorTree.ts` — add the id to the `switch` on `classId` (see lines 773-790 and
   968+) so bots use the class correctly.
5. `src/ai/BotManager.ts` — bot composition/roster handling.
6. `src/core/Simulation.ts` — class-specific simulation rules.
7. `src/render/EntityLayer.ts` — sprite selection for the class.
8. `src/render/VfxLayer.ts` — VFX for the class's abilities.
9. `src/render/AimIndicator.ts` — aim indicator variant.
10. `public/assets/` — sprite + portrait PNG, and add entries to `public/assets/manifest.json`
    (`sprites` and `portraits` sections). Icons live in `public/assets/icons/`.
11. `src/types.ts` — `ClassStatRatings` (line 43) if the class needs new rating axes.

### Adding a new map

1. `src/types.ts` — add the id to the `MapId` union (line 12).
2. `src/data/maps.ts` — add the grid to `MAPS` (line 311) and the id to `MAP_ORDER` (line 422).
   The grid is a `TileType[][]` of `GRID_WIDTH x GRID_HEIGHT` (21 x 33), symmetric by convention.
3. `src/ui/Lobby.ts` — map select list.
4. `src/render/Renderer.ts` + `src/render/TileLayer.ts` — tile theme/colors per map
   (`MapThemeColors`, `types.ts:434`).
5. `src/core/MapEngine.ts` — map-specific engine setup.
6. `public/assets/` — map preview PNG (`public/assets/maps/<id>_preview.png`) and tile PNGs
   (`public/assets/tiles/<id>_floor.png`, `_wall.png`, `_bush.png`, `_crate.png`, `_core.png`),
   plus the `tiles`/`maps` entries in `public/assets/manifest.json`.

---

## Conventions

- **Strict TypeScript.** No `any` unless truly unavoidable. `noUnusedLocals` and
  `noUnusedParameters` are errors — remove dead code rather than suppressing it.
- **Import without extensions**: `import { Simulation } from './core/Simulation'`.
- **`import type` for type-only imports** — `isolatedModules` is on.
- **2-space indent**, single quotes, semicolons, trailing commas in multiline literals.
- **Named exports**, not default exports, except where a module has one obvious thing.
- Classes are `PascalCase`, functions and variables `camelCase`, constants `UPPER_SNAKE`.
- **The simulation is authoritative.** Rendering reads snapshots; it never mutates simulation
  state. Keep that boundary — it is what makes the 60 Hz fixed step deterministic.
- **Events, not return values,** for one-shot happenings (`SimulationEvent`), so the renderer
  and audio can react without polling.
- **Asset paths** use relative `./assets/...` paths from `public/` (`./assets/sprites/brawler.png`) so `vite.config.ts` (`base: './'`) works cleanly on GitHub Pages subpaths and PWA standalone installs.

---

## Gadgets (the second ability layer)

Every class has **three** gadgets; the player picks one in the lobby and brings it into the match.
All gadgets use a **10s cooldown** except `hunter_mines` (per-mine recharge).

### Files

| File | Role |
| :--- | :--- |
| `src/data/gadgets.ts` | The registry: `GADGETS` (all 24 defs), `GADGETS_BY_CLASS` (3 per class), `DEFAULT_GADGET_BY_CLASS` |
| `src/entities/GadgetAbilities.ts` | `executeGadget(ctx, caster, input, angle)` — one `case` per gadget id |
| `src/core/Simulation.ts` | `updateGadgets()` (cooldowns + firing), `pullToward()`, damage hooks, zone behaviours |
| `src/ui/Lobby.ts` | The picker; `syncGadgetSelection()` |
| `src/ui/Hud.ts` | `updateGadgetButton()` — icon, radial cooldown ring, seconds |

### The data model

`GadgetState` (`src/types.ts`) is **flat on purpose** so the renderer and AI can read any field
without narrowing:

```ts
interface GadgetState {
  cooldown: number;     // seconds until ready
  activeTimer: number;  // duration of the active effect
  charge: number;       // generic magnitude (stored damage, damage multiplier)
  charge2: number;      // secondary magnitude (heal accumulator)
  charges: number;      // ammo-like charges (sniper mines: 3)
  chargeRegen: number;  // seconds until the next charge regenerates
  aimAngle: number;     // direction the gadget is pointing
  active: boolean;      // is the effect currently running
}
```

`GadgetId` is a **string union** in `src/types.ts` — adding a gadget means adding the id there.

### Adding a new gadget — every touch point

1. `src/types.ts` — add the id to the `GadgetId` union.
2. `src/data/gadgets.ts` — add the `GadgetDef` to `GADGETS` **and** the id to that class's
   `GADGETS_BY_CLASS` array (3 per class). Both, or the lobby will not show it.
3. `public/assets/icons/gadgets/<id>.svg` — the icon (64x64, house style: dark disc, coloured
   ring, outlined glyph). See `public/assets/icons/flash.svg` for the template.
4. `src/entities/GadgetAbilities.ts` — add a `case '<id>':` to `executeGadget`.
5. `src/render/VfxLayer.ts` — if the gadget spawns a zone, add a `case '<zone type>':` to
   `drawZones`; if it spawns a projectile, add a `case '<projectile kind>':` to `drawProjectiles`.
6. `src/render/EntityLayer.ts` — `drawBodyAuras` for any aura around the caster.
7. `src/ai/BehaviorTree.ts` — `shouldUseGadget()` needs a trigger rule for the new id, or bots
   will never use it.

### How the mechanics hook in

- **Damage modifiers** live in `Simulation.applyDamage` (bulwark block, damage bank
  storage + 30% reduction, red circuit redirect).
- **Attack overrides** live in `ClassAbilities.executeAutoAttack` (assassin dash/poison
  frenzy, jester damage surge, hunter scope pierce-walls).
- **Zones** are simulated in `Simulation.updateZones`; the generic damage/heal tick applies
  when `tickInterval > 0` and `damagePerTick`/`healPerTick` are set. Set `tickInterval: 0`
  if the zone does its own work (like the proximity mine, which detonates once).
- **Visibility rules** live in the render layer: `VfxLayer` tracks `viewerTeam` and
  `viewerClassId` so mines can hide from enemies but not from the Neon Assassin.
- **Camera** — the Cyber Scope zoom is in `Renderer.updateCamera` (`baseZoom * 0.82`).

### Gotchas

- `GADGETS` is a `Record<GadgetId, GadgetDef>` — TypeScript will fail the build if you add a
  union member without adding the definition.
- The Damage Bank is a **two-press** gadget: the first press starts banking, the second
  releases the stored damage. `executeGadget` handles the second press internally.
- Gadget projectiles need `ProjectileKind` entries in `src/types.ts` before they can spawn.
- `InputState.gadgetJustPressed` is an edge trigger consumed by `InputManager.sample()`.


---

## Rules for agents working on this repo

1. **Run `npm run typecheck`, `npm test`, and `npm run build` before you say you are done.** GitHub Actions runs all three on push to `main`.
3. **Do not change the launcher contract.** `scripts/launch.mjs` and `scripts/serve-dist.mjs`
   are what students actually double-click. If you add a dependency, keep `package-lock.json`
   in sync so the install step stays deterministic.
4. **Do not add a runtime dependency** without a reason — the offline fallback exists so
   students without internet can still play the prebuilt bundle.
5. **Do not commit `node_modules/` or `dist/`** — both are gitignored.
6. **Keep `public/assets/manifest.json` in sync** when you add or rename an asset file.
7. **Preserve the `TileType` numeric union.** Changing its meaning silently corrupts every map.
8. **Do not hand-edit `dist/`** — it is a build output, regenerated by `npm run build`.

---

## Regenerating art assets

`scripts/process_assets.py` is the asset pipeline (source concept art in `docs/concept-art/`
→ processed sprites/tiles/portraits in `public/assets/`). It needs Python with `numpy`,
`Pillow`, and `scipy`. It is **not** required to build or play the game — only to regenerate
artwork from scratch.

```bash
python scripts/process_assets.py --help
```
