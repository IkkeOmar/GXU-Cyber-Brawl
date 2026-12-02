# GXU Cyber Brawl // Neon Arena

A fast-paced 2.5D top-down cyberpunk arena brawler built with **TypeScript**, **PixiJS v8**, **Yuka**, **EasyStarJS**, and **Mistreevous**.

---

## 🎮 Play it — one click

### Windows
**Double-click `PLAY GAME.bat`.**

That is it. The launcher checks that Node.js and npm are installed, installs the dependencies, starts the dev server, and opens the game in your browser. If Node.js is missing, it offers to install it for you.

### macOS
**Double-click `PLAY GAME.command`.** (First time only: right-click → *Open* to allow it.)

### Linux
```bash
bash play-game.sh
```

**What the launcher does for you:**

| Step | Behaviour |
| :--- | :--- |
| 1. Node.js check | Requires Node 18+. On Windows it offers a one-click install via `winget` if Node is missing. |
| 2. npm check | Confirms npm is reachable. |
| 3. Dependency check | Compares `package-lock.json` against the installed tree — installs only if something is actually missing or stale. |
| 4. `npm install` | Runs automatically on first launch (~35 s). Skipped entirely when everything is already up to date. |
| 5. `npm run dev` | Starts Vite and opens the game at `http://localhost:5173/`. |

**Keep the terminal window open while you play** — that is the server. Press `Ctrl+C` in it (or just close the window) to stop.

> **No internet?** If `npm install` cannot reach the npm registry, the launcher falls back to serving the pre-built `dist/` bundle instead, so the game still runs. You just lose live-reload editing until you are back online.

### Manual start

```bash
npm install
npm run dev
```

### Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Type-check (`tsc`) and build production bundle to `dist/` |
| `npm run typecheck` | Run strict TypeScript checking (`tsc --noEmit`) |
| `npm run preview` | Preview the production build locally |
| `npm run setup` | Install dependencies only (no server) — the same check the launcher does |
| `npm run launcher` | Run the full launcher (checks + install + server) |
| `npm run serve:dist` | Serve the pre-built `dist/` bundle without installing anything |

### Launcher flags

```bash
node scripts/launch.mjs --check        # check only, install nothing, start nothing
node scripts/launch.mjs --setup-only   # check + install, then exit
node scripts/launch.mjs --skip-install # never run npm install
node scripts/launch.mjs --no-browser   # do not open a browser window
```

---

## 🔧 Modifying the game

The game is plain TypeScript — no build step to fight, no proprietary tooling. Change anything in `src/`, save, and the browser hot-reloads instantly.

| Path | Contents |
| :--- | :--- |
| `src/core/` | Simulation loop, map engine, pooling, spatial grid |
| `src/entities/` | Class ability definitions |
| `src/ai/` | Bot behaviour trees, A* pathfinding, steering |
| `src/render/` | PixiJS renderer, tiles, VFX, HUD layer |
| `src/ui/` | Lobby, HUD, tooltips |
| `src/data/` | Class stats and map definitions |
| `src/audio/synth.ts` | Procedural Web Audio synth (zero asset files) |

**Using AI to augment it?** The repo ships with [`AGENTS.md`](AGENTS.md) describing the architecture, conventions, and the commands an AI coding agent should run. Point Claude Code, Cursor, Codex, or any agent at the project root and it will read that file first.

---

## Controls

### Desktop (Keyboard + Mouse)
- **Move:** `W A S D` or `Arrow Keys`
- **Aim:** Mouse cursor
- **Primary Attack / Auto-Aim:** `Left Click` (or `Space`)
- **Super Ability:** `E` or `Right Click`
- **Flash (3.5-tile Blink, 16s CD):** `F` or `Shift`

### Mobile / Touch
- **Left Pad:** Virtual movement joystick
- **Right Pad:** Drag to aim & release to fire (tap for smart Auto-Aim)
- **Ability Cluster:** Dedicated **Super** charge ring & **Flash** radial cooldown buttons

---

## Playable Classes (Level 1 Stats)

| Class | Role | HP | Damage | Range | Ammo | Reload | Primary Attack | Super Ability |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- | :--- |
| **Cyber-Brawler** | Fighter | 5400 | 780 | 3.5t | 3 | 1.55s | **Cyber Combo** — wide melee cone | **Whirlwind Spin** — 1250 AOE dmg + 30% speed (2s) |
| **Defender Mech** | Tank | 7000 | 920 | 2.5t | 3 | 1.45s | **Heavy Cleave** — heavy frontal arc | **Shockwave Slam** — 780 dmg + knockback + 3s team shield |
| **Cyber-Medic** | Support | 3800 | 650 | 7.0t | 3 | 1.45s | **Bio-Pulse Bolt** — heals allies (780) / Bio-Poison (75/0.75s) | **Heal Drone** — 600 HP/s in 3.5t green ring (4s) |
| **Neon Assassin** | Rogue | 3600 | 780 | 3.0t | 4 | 1.15s | **Shadow Combo** — 1st/last dash (720) + middle slashes (820) + Venom Poison | **Shadow Smoke Nova** — 2.5s invis + speed + 8 piercing shurikens (680 + Poison) |
| **Cyber-Hunter** | Sniper | 3000 | 1950 | 9.5t | 1 | 1.85s | **Railgun Shot** — high-velocity thin slug | **Laser Pierce** — 2200 dmg beam (11.0t) piercing walls & foes |
| **Hazard** | AOE Bomber | 3600 | 740 | 6.5t | 2 | 1.9s | **Lobbed Bomb** — lobs over walls + Burn (90/0.75s) | **Cluster Barrage** — 1250 dmg cap + Burn + breaks crates |
| **Jester** | Trickster | 4600 | 920 | 6.0t | 3 | 1.35s | **Chaos Arsenal** — random Shotgun / Collimated Gun (880) / Slash (980) | **Random Cyber-Box** — Smoke Invis, Stun Pulse, Speed+Heal, or Plasma Blast |
| **Glitcher** | Disruptor | 4200 | 580 | 7.0t | 3 | 1.6s | **Shock Mine** — 2.5s persistent electric zone | **Gravity Well** — 4t escapable vortex (2s) + 650 dmg |

---

## Modes, Maps & Match Options

- **Game Modes:**
  - **Core Grab:** Energy Cores spawn at the central core tile every 7s. Hold 10+ team cores to start a 15s win countdown (or finish with the highest count when time expires). Eliminated carriers drop their held cores.
  - **Bounty:** Fast-paced elimination mode where kills score points for your team.
- **Maps (Symmetrical 21×33 Arenas, 48px tiles):**
  - **Neon Sub-Cavern:** Bio-luminous 3-lane cavern with 2-tile spawn cover, deep flank bush corridors, Flash-jumpable L-walls, and a crate-guarded core pit.
  - **The Underbelly Void:** Open-sightline reactor conduit with twin flank bush islands, Flash-jumpable diagonal baffles, and high-risk crate lanes to mid.
  - **Plasma Foundry:** Molten industrial forge featuring staggered furnace walls, Flash-able slag trenches, dense crate chokepoints, and crimson ambush vents.
  - **Cryo-Nexus:** Icy cyber-vault with symmetrical cryo-crystal pylons, stealth frost-mist lanes, Flash-jumpable prism shields, and wide mid rotations.
- **Match Customization:** `1v1` / `2v2` / `3v3` team sizes, `Easy` / `Normal` / `Hard` AI difficulty, and `Balanced` or `Random` bot team compositions.

---

## Tech Stack

- **Renderer:** [PixiJS v8](https://pixijs.com/) (`pixi.js`)
- **Simulation:** Fixed 60 Hz deterministic TypeScript engine with object pooling & spatial hash grid
- **AI:** [Mistreevous](https://github.com/nikkorn/mistreevous) behavior trees, [EasyStarJS](https://github.com/prettymuchbryce/EasyStarJS) A* pathfinding, and [Yuka](https://mugen87.github.io/yuka/) steering behaviors
- **Audio:** Zero-asset procedural Web Audio API synthesizer (`src/audio/synth.ts`)
- **Tooling:** Vite + TypeScript (strict mode)
