# Acceptance gates — Premium Arena + Dead Circuit sprint

Nothing is "done" until every gate below passes on branch `premium-arena-pve`.

## 1. Build and regression

| Gate | Command | Pass |
|---|---|---|
| Types | `npm run typecheck` | 0 errors |
| Tests | `npm test` | all green (existing 18 + new) |
| Bundle | `npm run build` | succeeds, no new runtime dependency |
| Launcher contract | `node scripts/launch.mjs --check` | still passes |
| Browser smoke | `node e2e/run.mjs` | every mode boots, zero console errors |
| Browser perf | `node e2e/run.mjs --perf --baseline e2e/baseline-perf.json` | p95 frame time ≤ 1.25× baseline per mode |
| Soak | `node e2e/run.mjs --soak 120` | heap growth ≤ 25% after warm-up |

## 2. Rules and determinism

- Dead Circuit rule tests: rounds, Salvage, breaches, all six stations, rig-mod cap, downed /
  bleed-out / revive / Second Wind, squad wipe, Surge pity, Frenzy and boss rounds, skip intermission.
- Cyber Horde and PvP tests unchanged and green.
- Determinism: same seed + input log → identical `getStateHash()` for PvP, Horde, Outbreak.
- Fuzz: seeded random and adversarial inputs, 300+ ticks per mode, no NaN/Infinity, HP within
  [0, maxHp], cooldowns ≥ 0, bounded entity counts, legal phase.

## 3. Balance

- PvP: every class inside 47.5–52.3% win rate (`node scripts/balance-sim.mjs`).
- PvE difficulty bands from bot runs: easy 80–95% clear, normal 50–70%, hard 25–45%.
- Clear rate non-increasing across rounds (±3 pp); median time-to-kill rising 10–25% per round.
- No class or loadout wins more than 65% of PvE runs.
- Every run terminates before the tick cap.

## 4. Bot feel (`node tools/bot-feel-report.mjs`)

- Teammates and PvP bots: reaction 0.28–0.5 s mean with real variance; first-shot aim error
  3–10°; aim never settles to zero; ≤ 14 target switches per minute; ≤ 12% short dwells;
  ≤ 10% idle in combat; 0 stuck episodes.
- Teammates: ≤ 15% kill steals on player-engaged enemies; ≤ 35% of time beyond 8 tiles from the
  player; ≥ 60% revive success within 9 s; 0.5–6 callouts per minute, never closer than 7.5 s.
- Zombies: speed 55–80% of the player; strafing ≤ 0.2; lunge tell ≥ 0.5 s; horde on both sides
  of the player at least 40% of the time when four or more are close.

## 5. Visual

- Before/after screenshots of the arena on Low, Balanced and High (baseline in
  `/workspace/baseline-shots/arena.png`): walls and floor must read as different depths.
- Low preset uses zero runtime filters and no render-texture passes.
- No console errors or warnings from PixiJS on any preset.

## 6. Arena tune-up (only if applied)

`node tools/arena-tuneup.mjs`: with the centre-row crates, blue win rate within 3 points of 50%
on every map, every class inside 47.5–52.3%, match length within 10%, zero stuck bots, zero NaNs.
