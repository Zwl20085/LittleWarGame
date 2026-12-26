# LittleWarGame docs index / 文档入口

The game is implemented and released (5.1.0). 5.2 and stages A to E of 6.0 are built and not released, with the command
structure of battle groups (the structure of fronts was removed on 2026-12-25); 6.1 and 6.2 are planned. This page says
which document to trust for what.

**Work in progress is handed over in [handover/README.md](./handover/README.md) (2026-12-26): state, rules and work packages.**

## Which source wins

When two sources disagree, the higher one is right and the lower one is to be corrected:

1. **Data and code**: `docs/data/units.csv`, `docs/data/weapons.csv`, `docs/data/rules.json` (the game
   loads these files) and `src/`.
2. **[ARCHITECTURE_6.md](./ARCHITECTURE_6.md)** and **[CUTOVER_6.md](./CUTOVER_6.md)**: who commands what in 6.0 (battle groups,
   the force plan, unit actions), and what became of the structure of fronts.
3. **[V6_DESIGN.md](./V6_DESIGN.md)**: the 6.0 to 6.2 design and the owner's decisions (section 8). Its chapter 3 is replaced by 2.
4. **[COMBAT_MOVEMENT.md](./COMBAT_MOVEMENT.md)** and **[SUPPLY_DESIGN.md](./SUPPLY_DESIGN.md)**: the axioms of
   combat and movement, and supply Plan B (stage D of 6.0).
5. Everything else below. Older documents keep their record of why a rule exists, but their numbers
   and "current state" lines are not maintained.

The latest decision of the owner outranks all documents; write it into the document it changes.

## Current design

| Document | Use |
|---|---|
| [ARCHITECTURE_6.md](./ARCHITECTURE_6.md) (Chinese) | The new command structure of 6.0: why, the contract between its layers, decisions, measurements |
| [CUTOVER_6.md](./CUTOVER_6.md) (Chinese) | Record of the change from fronts to battle groups: what was removed, what was kept and where it lives, what is still missing |
| [STAGE_E_SPEC.md](./STAGE_E_SPEC.md) | Stage E: grenades, rockets, towed guns, fire missions, observation; specification with notes as built |
| [V6_DESIGN.md](./V6_DESIGN.md) | 6.0 to 6.2: the front line as the central object, drawn orders, traffic, rivers, engineers, heavy weapons, artillery tiers, air, sea; stages A to H and the decisions |
| [COMBAT_MOVEMENT.md](./COMBAT_MOVEMENT.md) | The axioms of combat and movement that hold in 5.2 and 6.0 |
| [SUPPLY_DESIGN.md](./SUPPLY_DESIGN.md) | Supply Plan B: resources, links and depots, the three supply states, the arms balance pass |
| [LABS.md](./LABS.md) | How to check numbers and behaviour: short scenarios only; the one long run before a release |

## Reference (as built)

| Document | Use | State |
|---|---|---|
| [data/units.csv](./data/units.csv), [data/weapons.csv](./data/weapons.csv), [data/rules.json](./data/rules.json) | The numbers the game loads | authoritative |
| [DOCTRINES.md](./DOCTRINES.md) | The four AI doctrines and their levers | as built (3.0) |
| [UPGRADES.md](./UPGRADES.md) | Unit upgrades | as built (3.0) |
| [UPDATER.md](./UPDATER.md) | Signed hot updater of the desktop app | as built |
| [MUSIC.md](./MUSIC.md) | Adaptive score; since 5.1 recorded pieces play first | as built |
| [PERFORMANCE.md](./PERFORMANCE.md) | Tick and frame budgets, perf tools, optimisation rounds | a log; the newest round is current |
| [GAME_DESIGN.md](./GAME_DESIGN.md) (Chinese) | Original product design. §2.1.1 lists the decisions that override the older text | partly historical |
| [BALANCE_SPEC.md](./BALANCE_SPEC.md) (Chinese) | Formulas for economy, combat, morale, supply, ballistics | formulas valid except §6 (supply: replaced by SUPPLY_DESIGN); number tables historical, see the data files and `src/sim/protection.ts` |
| [VISUAL_UX.md](./VISUAL_UX.md) (Chinese) | Visual and UI direction from before 1.0 | direction valid; the 5.0 renderer replaced the details |

## Historical

Results and plans of finished rounds. Do not take current numbers, commands or task lists from them.

| Document | What it was |
|---|---|
| [DEBUG_LAB.md](./DEBUG_LAB.md) | Anomaly detection in whole wars (3.0) |
| [lab/](./lab/) | Stored 2.2.1 baselines of the challenge lab's experience metrics |
| [archive/AI_DESIGN.md](./archive/AI_DESIGN.md) | 5.2: one logic for command, combat and movement, with the structure of fronts. What still holds is in COMBAT_MOVEMENT.md |
| [archive/COMMAND_V2.md](./archive/COMMAND_V2.md) | Supreme HQ, fronts, front commanders (2.0 to 5.2) |
| [archive/BALANCE_LAB.md](./archive/BALANCE_LAB.md) (Chinese) | Balance rounds 1.0 to 2.2 with long multi-seed runs; several probes it names are deleted |
| [archive/STRATEGY_LAB.md](./archive/STRATEGY_LAB.md) | Operation statistics and AI rounds up to 3.0; its diagnostic scripts were local and are gone |
| [archive/CHALLENGE_LAB.md](./archive/CHALLENGE_LAB.md) | Scripted strategies against the AI, and the definitions of the experience metrics `scripts/challenge.ts` still reports |
| [archive/AGENT_HANDOFF.md](./archive/AGENT_HANDOFF.md) (Chinese) | Module boundaries and work order written before the first prototype |
| [archive/V22_SPEC.md](./archive/V22_SPEC.md) | 2.2 team spec: directive, supply stocks, per-town production, economic buildings |
| [archive/V30_SPEC.md](./archive/V30_SPEC.md) | 3.0 team spec: doctrines, fronts, roads and rail, zones, perimeter, upgrades, updater |
| [archive/V30_CODEMAP.md](./archive/V30_CODEMAP.md) | Code map made for the 3.0 work packages |
| [archive/wp-status/](./archive/wp-status/) | Status notes of the 3.0 work packages |
| [archive/VISUAL_OVERHAUL_ROADMAP.md](./archive/VISUAL_OVERHAUL_ROADMAP.md) | Plan and results of the 5.0 visual overhaul |
| [archive/VISUAL_OVERHAUL_STATUS.md](./archive/VISUAL_OVERHAUL_STATUS.md) | Snapshot of 2026-12-10: 5.0 visual status and known issues |

Source comments, tests and the comments in `data/rules.json` still cite `V22_SPEC §n`, `V30_SPEC §n`,
`AGENT_HANDOFF §n` and `docs/BALANCE_LAB.md`, `docs/STRATEGY_LAB.md`, `docs/CHALLENGE_LAB.md`; those files are
now under `archive/`, as are `AI_DESIGN.md` and `COMMAND_V2.md`.

## Media

`media/` holds the images and clips used by the two READMEs.
