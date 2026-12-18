# Arena audit — the four maps measured against the research rules

Tool: `node --experimental-strip-types tools/map-audit.mjs [--json out.json]`
Rules: `docs/research/DIGEST.md` ("Arena / map design"). Measured 2026-12-18 on branch `premium-arena-pve`.

## What passes on all four maps

- **4-way symmetry**: exact on every map (0 asymmetric tiles).
- **Connectivity**: every walkable tile is reachable from the Blue spawn.
- **Spawn safety**: every spawn has 4 real exits (research asks for 2–3), and spawn-to-centre
  travel differs by at most 3 tiles between spawns (1 on Cryo-Nexus).
- **No dead ends**: 0 dead-end tip tiles, 0 pockets behind a single tile, 0 chokepoints that cut
  off six or more tiles. The arenas are open, which suits a brawler.
- **Jump pads**: 4 per map.

## What fails

| Map | Centre-row sightline | Straight runs > 9 tiles | Centre exposure |
|---|---|---|---|
| Neon Sub-Cavern | 19 tiles | 22 | 89% |
| The Underbelly Void | 21 tiles | 30 | 77% |
| Plasma Foundry | 21 tiles | 27 | 88% |
| Cryo-Nexus | 21 tiles | 32 | 91% |

1. **The centre row is one unbroken firing lane.** On every map the row through the objective
   (row 16) is open for 19–21 tiles. The Cyber-Hunter's range is 9 tiles, so a sniper can stand at
   the far edge of the centre row and shoot the objective with nothing in between. The bushes that
   sit on that row at columns 7 and 13 do not stop this: bushes give stealth, not cover.
2. **The outer edge lanes are open for the full map height** (33 tiles on columns 1–2). That is a
   deliberate flank-lane design, but it means a sniper on an edge can cover an entire side.
3. **The objective is exposed from almost everywhere near it** (77–91% of tiles within 6 tiles have
   line of sight to the centre). The research wants the centre to be high-risk but contestable from
   several sides; today it is mostly just exposed.

## Proposed fix A (small, low-risk): make the centre row real cover

Swap the two mid-row bushes flanking the core for destructible crates, one tile each side:

| Map | Tile | Now | Proposed |
|---|---|---|---|
| cavern | (7,16) and (13,16) | bush | crate |
| void | (7,16) and (13,16) | bush | crate |
| foundry | (7,16) and (13,16) | bush | crate |
| nexus | (7,16) and (13,16) | bush | crate |

Why crates and not walls: crates block movement and non-lobbed projectiles, they can be shot out
(so the lane reopens during a match and becomes a decision), they respawn, and they keep the
4-way symmetry because row 16 is its own vertical mirror. It turns the centre into a 5-wide room
with two destructible doors instead of a 19-tile corridor.

Acceptance gate before keeping it: `node scripts/balance-sim.mjs` on the same seed set before and
after, per map — every class stays inside the 47.5–52.3% win-rate band, no stuck bots, no NaNs,
and the average match length does not move by more than 10%.

## Proposed fix B (optional, larger): break the edge lanes

Add an offset wall stub on each edge lane roughly every 8–9 tiles. This changes rotation timing and
should only be done together with fix A, under the same balance gate. Not recommended for this
sprint: the maps are balanced today (47.5–52.3% over 768 matches) and edge lanes are where
short-range classes currently find room.

## What this means for the premium pass

The visual pass does not need a map change to work, but it should make the existing structure read
better: wall height and baked AO will separate the open lanes from the cover blocks, and the crates
on the centre row (fix A) will give the objective a readable frame.
