# GXU Cyber Brawl — "Premium Arena + Dead Circuit" upgrade plan

Branch: `premium-arena-pve`. Do not push to `main`. No agent may run `git commit` or `git push`.

## Goal

1. Make the in-match arena look and feel premium (depth, lighting, juice, ceremony, audio).
2. Make PvE feel like a different game from PvP: two distinct co-op modes and three distinct
   species of bot (teammates, PvP opponents, zombies).
3. Prove it with an extensive automated test process.

Hard constraints (from `AGENTS.md`): strict TypeScript, no new runtime dependencies, the
one-click launchers keep working, the simulation stays authoritative and deterministic,
Low graphics quality must stay cheap for weak student laptops.

## Modes after this upgrade

| Mode | Type | Shape |
|---|---|---|
| Core Grab / Star-Bounty / Cyber Control | PvP vs bots | unchanged rules |
| **Cyber Horde** | PvE **mission** (round-limited, specific goal) | 5 waves, bosses on 3 and 5, sector stabilization 0→100%, optional Endless Overdrive |
| **Dead Circuit** (`outbreak`, new) | PvE **survival** (endless rounds, BO-Zombies-like) | rounds, Salvage economy, barricaded Breach Points, buy stations, downed + revive, Surge drops, special rounds |

Everything that both PvE modes share must use `isPveMode(mode)` from `src/types.ts` instead of
`mode === 'horde'`.

## Shared contracts (already in `src/types.ts` — do not rename)

- `GameMode` now includes `'outbreak'`; `isPveMode`, `PVE_MODES`, `PveMode`.
- `BrawlerState`: `downed`, `bleedoutTimer`, `reviveProgress`, `reviveTargetId`, `rigMods`,
  `secondWindCharges`.
- `InputState`: `interactPressed`, `interactJustPressed` (hold to buy / repair).
- `MatchConfig.seed?: number`.
- `MatchState`: `outbreak`, `pendingCallouts`. `SimulationSnapshot`: `outbreak`, `callouts`.
- `OutbreakState`, `BreachPointState`, `OutbreakStationState`, `OutbreakPrompt`, `BotCallout`,
  `RigModId`, `SurgeKind`, `OutbreakStationKind`, `OutbreakRoundType`.
- `SupplyDropKind` includes the four Surge kinds.
- `SettingsState.announcer: boolean`.
- New `SimulationEvent` types: `roundStart roundClear specialRound salvage buy buyFail downed
  revived bleedout breachTear breachRepair breachOpen surge emp squadWipe callout finalKill`.
- `ISimulationEngine.skipOutbreakIntermission?()`.

### Cross-module APIs the agents must implement exactly

Renderer (`src/render/Renderer.ts`):

```ts
public startIntro(opts?: { durationSec?: number }): void;  // camera flyover + wide establishing shot
public get introActive(): boolean;
public skipIntro(): void;
public setTimeScale(scale: number): void;                   // visual-only slow-mo factor (1 = normal)
```

Simulation (`src/core/Simulation.ts`):

```ts
public readonly rng: () => number;      // seeded mulberry32, used for ALL sim randomness
public getStateHash(): number;          // FNV-1a hash of the authoritative state, for replay tests
public skipOutbreakIntermission(): boolean;
public selectHordeAugment(id: HordeAugmentId): boolean;    // existing
```

Bots (`src/ai/BotManager.ts`): take randomness from `sim.rng` only (no `Math.random`), so a
seed + input log replays identically.

## Dead Circuit rules (authoritative numbers)

- **Rounds.** Round N spawns `clamp(round((6 + 2.2N + 0.12N²) * teamScale), 6, 60)` zombies;
  `teamScale` = 0.6 / 0.8 / 1.0 for solo / duo / trio. Max alive at once = `min(10 + N, 24)`.
  Zombie HP = `base * min(6, 1 + 0.18(N-1))` for N ≤ 10, then `+8%` per round.
  Intermission 9 s (skippable). Round ends when every zombie of the round is dead.
- **Composition.** R1–2 runners only. R3+ spitters. R5+ brutes. Every 5th round is a **Frenzy**
  round (fast runners, low HP, guaranteed Surge drop). Every 10th round adds a boss.
- **Salvage** (squad-shared pool, starts at 500): +10 per damaging hit, +50 per kill,
  +100 per brute, +250 per boss, +20 per plank repaired. `double_salvage` doubles income.
- **Breach Points.** 4–6 perimeter tiles per map, chosen automatically (walkable perimeter
  tiles far from Blue spawns, spread out). Each has 6 planks. A zombie queued at a breach tears
  one plank every 1.6 s (faster with more zombies behind it) before it can enter. Players repair
  by holding Interact within 1.6 tiles: 20 Salvage per plank, 0.6 s each.
- **Stations** (hold Interact within 1.5 tiles; 0.45 s hold; 30 s station cooldown):
  - Blind Cache 950 (+250 per use, cap 1750): random Cyber-Augment for the buyer.
  - Rig Mods, max 2 per brawler: Plating (+35% max HP, full heal) 2500 · Overclock Coil
    (−30% reload, +20% fire rate) 3000 · Second Wind (one self-revive) 2000.
  - Charge Station 400: super charged, gadget ready, ammo full.
  - Stim 300: heal 50% of max HP.
- **Downed / revive.** At 0 HP: Second Wind fires if owned (revive at 40% HP after 1 s).
  Otherwise the brawler is `downed` with a 30 s bleed-out; zombies ignore downed brawlers.
  A teammate within 1.5 tiles revives in 2.5 s (automatic, no key); the reviver cannot attack
  while reviving. Bled-out brawlers return at the start of the next round with 50% HP.
  Squad wipe (everyone downed or dead) ends the match as a defeat.
- **Surge drops.** One per ~35 kills with a pity timer (never more than 60 kills without one):
  `full_charge`, `double_salvage` (20 s), `emp` (kills every non-boss zombie on the map),
  `overclock` (15 s of double damage).

## Bot species (the feel requirement)

- **Teammates** (Blue bots in PvE and PvP): reaction delay 300–450 ms from a log-normal
  distribution, aim error that starts 4–8° off and decays with overshoot, roles
  (anchor / entry / support), revive-first priority, never last-hit an enemy the player has
  been duelling, callouts via `state.pendingCallouts`, personality scalars per bot.
- **PvP opponents**: same senses as the player (no wall tracking), telegraphed wind-ups,
  capped turn rate, difficulty changes decisions not stats.
- **Zombies**: no strafing or dodging, shamble at 60–75% of player speed with per-zombie angular
  noise, encirclement (approach arcs), a telegraphed lunge (0.6–0.8 s tell), specials with
  distinct audio, barricade bashing, group pressure instead of duels.

## File ownership (one owner per file — never edit another owner's file)

| Owner | Files |
|---|---|
| SIM | `src/types.ts` (additive only), `src/core/**`, `src/data/**`, `tests/**`, `scripts/balance-sim.mjs` |
| RENDER | `src/render/**` |
| AI | `src/ai/**` |
| UI | `src/main.ts`, `src/input/**`, `src/ui/**`, `src/style.css`, `src/audio/**`, `public/assets/voice/**`, `index.html` |
| QA (later) | `e2e/**`, `docs/**` |

## Definition of done

`npm run typecheck`, `npm test`, `npm run build` all green; new tests cover every new rule;
PvP balance stays inside its existing 47.5–52.3% band; Low quality still boots on software GL.
