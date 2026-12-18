# Design brief: two round-based PvE modes — GXU Cyber Brawl

## 1. What makes the round loop work

The loop is *kill → earn → spend → face a harder round*. CoD's numbers are legible: 10 points per hit, 60 body kill, 100 headshot, 130 melee; doors 750–1,000; Mystery Box 950; perks from 2,500 and +500 per perk owned; 10 per rebuilt barricade plank ([hXcHector](https://www.hxchector.com/call-of-duty-black-ops-walkthrough/zombies/), [Zombies Wiki](https://nazizombies.fandom.com/wiki/Die_Maschine)). Round difficulty is a published curve — health 150 on round 1, +100 per round to 950 on round 9, then +10% per round — while spawn count grows with round and player count ([ZFRR](https://zfrr.me/hub/zombies-rounds-every-game/)). Relief valves: power-ups (max ammo, insta-kill, double points, nuke) and an ammo round every 4–5 rounds ending in a guaranteed max-ammo drop ([Power-Ups](https://breezewiki.com/callofduty/wiki/Power-Ups_(Zombies)), [Max Ammo Round](https://callofduty.fandom.com/wiki/Max_Ammo_Round)).

Why the rhythm works: every kill is an investment and the map is a budget. "Open the next room now, or buy a better rifle" was the founding design decision ([The Creation of CoD Zombies](https://www.youtube.com/watch?v=fKwWD6t_oLg)). And it uses the three wave-design levers in ascending order of quality: more enemies, then enemies that invalidate the current plan, then simply less recovery time ([Reign Creative](https://reigncreativellc.com/blog/wave-survival-game-design/)).

## 2. Adapting to a top-down arena brawler, originally

Rule: zero zombie fiction and zero CoD names. Re-skin everything into the game's own vocabulary — **Salvage** (currency), **Breach Gates** (doors), **Blind Cache** (box), **Rig Mods** (perks), **Vend Kiosks** (wall-buys), **Anomaly Rounds** (special rounds), **Surge** (power-ups).

| CoD system | Brawler version | Suggested numbers |
|---|---|---|
| Wall-buy / ammo | Vend Kiosk: refill 3 gadget charges or swap weapon | 750–1,200 |
| Door 750–1,000 | Breach Gate opens the next arena sector | 800 / 1,200 / 1,600 |
| Mystery Box 950 | Blind Cache: random weapon or finished Rig Mod | 950, +250 per use, cap 1,700 |
| Perks 2,500 +500 | Rig Mods, 2 slots, one per kit part (attack / super / gadget) | 2,500 then 3,000 |
| Barricade planks | 3 breach lanes: seal at 10/plank, enemies reopen in 8 s | 6 planks, 45 Salvage total |
| Power-ups | Surge: Full Charge, Overclock, Double Salvage, EMP, Auto-Seal | 1 per ~40 kills, pity timer, guaranteed after Anomaly Round |

Top-down brawlers scale on enemy mix and spawn windows, not bullet count ([twin-stick guide](https://solana.garden/guides/game-twin-stick-shooter-design-explained/)). Ammo is already a cooldown (3 shots, ~1.4 s reload), so scarcity becomes **super charge**; skip ammo starvation.

Each class's Rig Mod should rewrite how the primary, super or gadget plays — Brawler's cone reaches further, Medic's beam chains — not add flat stats. Cap stacks at 3 with diminishing returns. The six existing augments become the draft pool; seed two into the Blind Cache so the buy is a genuine gamble.

Bots get a role (frontline / hold point / medic); pay players for participation, not last hit, so a bot can't steal income.

## 3. New mode: "Blackout Run"

12 rounds, 14–16 min, two bosses. You win by extracting, not by killing — the modern fix for horde staleness ([Gears Horde Siege](https://www.gearsofwar.com/en-au/news/multiplayer/)).

- **Rounds 1–4, Seize:** hold two of three Vault zones for 25 s each. Teaches the arena and the economy; no boss.
- **Rounds 5–8, Hold:** defend both relays while they charge (2 × 60 s); first boss at round 8.
- **Rounds 9–12, Uplink:** uplink charges 3:20; two bosses at round 12. On completion the evac pad opens for 45 s.
- **Fail states:** squad wipe (one shared revive token), uplink timer expires, or both relays fall.
- **Curve:** r1–3 scarcity, no Rig Mods; first mod at r4; r5–7 the window (you feel strong); r8–10 the overtake; r11–12 the finale. Every third round adds a new *demand* — a ranged enemy, an enemy only a sealed lane stops, a shield-breaker — not just HP.
- **Anomaly Rounds at 4, 8, 11:** supply rounds before bosses, guaranteed Full Charge.
- **Scoring:** 1★ clear, 2★ clear under 15:00, 3★ no squad wipe. Score = 50 per round + 200 per objective + 25 per assist.

## 4. How the two modes differ

| | Existing Horde | Blackout Run |
|---|---|---|
| Length | 5 waves + endless | fixed 12, hard stop |
| Question | can you survive? | can you finish the job? |
| Difficulty | count and HP (boss 7,600) | composition, clock, objectives |
| Tempo | 3.5 s gap + 6.5 s draft | 12 s spend window, drafts at 4 / 8 / 11 |
| Loss | wipe | wipe, objective, or clock |

Horde is a survival sandbox; Blackout Run is a timed mission on the same kit.

## 5. What to avoid

1. **Repetition.** More enemies is the weakest lever; an enemy that invalidates the current plan is the strongest ([Reign Creative](https://reigncreativellc.com/blog/wave-survival-game-design/)).
2. **Flat tension.** Constant pressure stops registering. Peaks need valleys, the finale must be the highest peak ([Hayao Design Codex](https://hayao.dev/docs/codex/pattern-pacing-and-tension)), and a director should cut threats when the squad is overwhelmed ([Valve, GDC 2009](https://steamcdn-a.akamaihd.net/apps/valve/2009/GDC2009_ReplayableCooperativeGameDesign_Left4Dead.pdf)).
3. **Runaway builds.** Uncapped +18% damage and +10% lifesteal per pick makes round 8 trivial. Cap stacks, make late mods trade off, and cap enemy HP scaling — CoD caps health at round 55 or 74 and lets damage keep rising ([ZFRR](https://zfrr.me/hub/zombies-rounds-every-game/)).
4. **Kill theft.** Last-hit currency punishes playing well with others. Split it: personal Salvage from damage contributed, team Alloy from objectives.
5. **Dead teammates.** Bots idle at the back or ignore the objective. Leash them to the current objective and scale enemy *count*, not only HP, with party size ([ZFRR](https://zfrr.me/hub/zombies-rounds-every-game/)).
6. **Dead air.** Long shop breaks kill tempo: make them skippable and cap at 12–15 s. Power-ups need a pity timer so bad luck can never end a run ([Power-Ups](https://breezewiki.com/callofduty/wiki/Power-Ups_(Zombies))).
