# Research digest (sources verified 2026-12-18)

Condensed from five research briefs. Full briefs with links: `docs/research/`.

## Arena / map design
- Three readable routes, one chokepoint each; no position covers them all. Centre fastest and most exposed.
- Every choke needs a pressure release (crate, jump pad) or it becomes a stalemate.
- Break straight sightlines longer than ~8 tiles; L-walls give near and far sides.
- Less cover is better; low cover beats tall. Bushes sit beside hard cover, not as mid-lane islands.
- Spawn safety by construction: 2–3 exits, none visible from enemy-held space, equal travel time to centre.
- Centre objective must be high-risk; power-up nodes go in side pockets, not inside the centre's shell.
- Pitfalls: dead ends, one dominant sightline, spawn camping, overfilled arenas, unreadable team colours
  (reserve saturation for characters), visual noise, uniform lighting, perfectly mirrored landmarks.
- Premium 2D look: layer by depth (far = lower contrast), light in pools not evenly, contact shadows under
  everything, edge treatment (dark AO at wall bases, rim highlight on tops, darker side faces), fade walls
  that occlude the player. Use PixiJS filters sparingly; bake instead.

## Zombies / round-based PvE
- The loop is kill → earn → spend → harder round. "Open the next room or buy a better gun" is the tension.
- Wave levers in ascending quality: more enemies < enemies that invalidate the current plan < less recovery time.
- Relief valves: power-up drops, a special round every 4–5 rounds ending in a guaranteed drop.
- Scale on enemy mix and spawn windows, not bullet count. Ammo is a cooldown here, so scarcity = super charge.
- Buyables should rewrite how an ability plays, not add flat stats. Cap stacks.
- Pay for participation, not last hit, so bots cannot steal income.
- Pitfalls: repetition, flat tension (peaks need valleys; the finale is the highest peak), runaway builds,
  kill theft, dead teammates, dead air in shop breaks.

## Bot feel
- Teammates: first reaction 300–450 ms (log-normal, never constant); aim starts 4–8° off, decays over
  0.4–0.8 s, overshoots 15–25%, never zero; capped slew. Priority: revive → enemy attacking the player →
  enemy the player damaged → nearest. Never last-hit an enemy the player has duelled >1 s. One role per bot,
  re-evaluated every 3–5 s, never mid-fight. Pings only for things the bot perceived; cooldown 8–15 s.
  Mistakes in ~1 in 10 fights. Four personality scalars so bots do not feel cloned.
- PvP bots: difficulty changes brains, not stats. Same eyes as the player, 1.5–3 s memory of last known
  position, telegraphed wind-ups 150–250 ms with punishable recovery, dodge chance by difficulty on a cooldown.
- Zombies: no strafe/retreat/dodge; shamble 60–75% of player speed with angular noise; lunge with a 0.6–0.8 s
  tell and ~0.5 s recovery; flow-field to target + separation + noise so the crowd closes from all sides;
  1–2 hits to kill for commons, pressure by encirclement; specials announce themselves with a distinct sound;
  barricades delay, they do not wall.
- Pitfalls: aim error converging to zero, constant reaction time, idle states with no fallback, objective
  blindness, target jitter (add dwell ≥1 s), wedged bots, rubber-banding.

## Premium feel in PixiJS v8
- Cost scales with full-screen passes, not sprites. Blend modes, tints and pre-baked textures are nearly free;
  filters, masks and render-texture passes are not. `Text` re-uploads on every change — use `BitmapText` for
  damage numbers. v8 has no official 2D lighting system; bake the look.
- Order of work: fake wall height (top face + darker front face + blurred offset shadow) and one baked
  multiply AO texture → tiered hitstop (30–50 ms light, 60–90 ms heavy, 120–200 ms kill) + squash/stretch +
  white impact frame → camera trauma, zoom punch 1.03→1.0 on kills → fog, floor variation, vignette →
  damage numbers and kill burst → intro flyover, lineup, countdown, slow-mo final kill (1 → 0.25, hold
  ~1 s, ease back, letterbox, music low-pass) → audio buses + ducking + announcer → adaptive music layers.
- Presets: Low = baked AO + wall faces + glow sprites + vignette, no filters, no render textures, no screen
  flash. Balanced adds fog, screen flash, more particles, zoom punch. High adds half-res emissive blur.
- Audio: buses music/sfx/voice/ui → compressor; duck music −6 to −10 dB under voice with ~20 ms attack and
  ~400 ms release; one announcer line at a time with priority; SFX pitch-randomised 2–4%, duplicates within
  50 ms collapsed.

## Testing
- Layers: (1) determinism — same seed + input log → identical state hash; (2) invariants + input fuzzing —
  no NaN/Infinity, HP and cooldowns in bounds, entity conservation, no soft-lock; (3) balance — seeded bot
  runs per PvE mode, win-rate bands easy 80–95% / normal 50–70% / hard 25–45%, clear rate non-increasing
  across rounds, TTK rising 10–25% per round, no archetype above 65%; (4) replay goldens; (5) browser E2E
  with Playwright + headless Chromium (`--use-gl=swiftshader`), a `window.__game` hook and a `data-ready`
  signal, 6–8 screenshot baselines, threshold 0.15 / maxDiffPixelRatio 0.01–0.02; (6) perf and soak — rAF
  p50/p95/p99, long tasks, heap growth, relative gates versus `main`.
- Pitfalls: sleeps and `waitForTimeout`, over-mocking the sim, happy-path-only AI tests, unbounded screenshot
  suites, unpinned Node/Playwright versions.
