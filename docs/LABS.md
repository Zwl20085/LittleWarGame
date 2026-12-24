# Labs: how numbers and behaviour are checked

Rule (owner, 2026-12-23; `V6_DESIGN.md` section 8, item 6): **no lab needs a long run.** A check that
takes minutes of wall time is not a lab. A long run exists only as the last check before a release.

This file describes the tools as they stand on 2026-12-23. The
code is the authority: `package.json` scripts, `scripts/lab/start.mjs` and `scripts/lab/main.ts`.

## Short tools (use these while working)

| Command | What it does |
|---|---|
| `npm run lab` | Runs short scenarios (`scripts/lab/main.ts run`). Arguments: scenario, group, family or a JSON file; `--n`, `--set`, `--ab`, `--jobs`, `--json`. |
| `npm run lab:sweep` | One key over several values on the same scenarios (`sweep KEY --values v1,v2`). |
| `npm run lab:list` | Lists the scenarios. |
| `npm run test:fast` | Unit tests without the files named in `tests/slowFiles.json`. |
| `npm run typecheck` | `tsc --noEmit`. |

`npm run quickwar` plays whole wars at reduced size (`scripts/quickwar`). It is not part of the lab
and is not needed for day-to-day work.

## Scenario families

A scenario is a short experiment that belongs to one **family** and has a wall-time budget
(`budgetS`, at most 30 s; `scripts/lab/core/family.ts`). The lab exits with an error when a scenario
runs over its budget or, on the shipped data, leaves its `expect` bands.

| Family | What runs | Code | Scenario files | Runs, budget |
|---|---|---|---|---|
| combat | two sides fight on a small field | `scripts/lab/battle/` | `scripts/lab/scenarios/*.json` | 24 runs, 5 s |
| movement | columns cross a map by the sim's movement step | `scripts/lab/movement/` | `scripts/lab/scenarios/movement/` | 4 runs, 5 s |
| command | two preset armies under the sim's own HQ and front planners (`sim.step`) | `scripts/lab/command/` | `scripts/lab/scenarios/command/` | 2 runs, 15 s |
| supply | fronts short of ammunition, one stock, a truck fleet, the sim's convoy logic | `scripts/lab/supply/` | `scripts/lab/scenarios/supply/` | 2 runs, 15 s |

A new family is a folder with a `family.ts`, one line in `scripts/lab/families.ts` and scenario files
in `scripts/lab/scenarios/<name>/` (the folder must not exist before the family does: the lab reads
every folder there as a family). Add the folder to `scripts/lab/tsconfig.json` too.

```
npm run lab -- command                       # all command scenarios (about 1 minute on 2 threads)
npm run lab -- supply                        # all supply scenarios (about 1 minute)
npm run lab -- line-equal-blobs --n 1        # one scenario, one run
npm run lab -- command --ab SECTOR_AB=off    # the same seeds with and without a switch
npm run lab:sweep -- SUPPLY_PLAN.reserveLoads --values 1,2,4,8 --n 1 sustained
npm run lab:list -- command supply
```

A scenario's `expect` bands in these two families hold only invariants (no unit off the map, every
truck accounted for, nobody lost where there is no enemy), not opinions about balance.

### Family "command"

Ground (`command/arena.ts`): level country 2800 m west-east by 1600 m. Faction 0's capital is on the
west edge, faction 1's on the east edge; each side owns five villages in a column 250 m from the
middle, so the two sides' ground meets on a north-south line of 1400 m. `map`: `open`; `river` (a
river down the middle, the main road's bridge at z 0, a ford `fordZ` m along it); `village` (a
neutral village with houses in the middle). Armies are placed as a `blob` (a filled disc) or a `line`.

The run is `sim.step` itself: HQ, theatre, sectors, front planners, unit AI, fire, capture. Frozen,
so that the result is about command only: no production (every unit type paused), both treasuries
put back every second, every unit's ammunition put back to full every second, no trucks. Both HQs
have the same doctrine (`builder`) unless the scenario's `doctrines` says otherwise. The army scale
is the shipped one (`armyScale` in a scenario changes it).

Metrics (`command/run.ts`; every value is given for the west and the east side; "end" is the mean of
the last 30 s, "lowest" is taken from second 60 on):

| Column | Metric keys | Meaning |
|---|---|---|
| front covered % (sim) | `simCoverEnd`, `simCoverMin` | `frontCoverage(world, faction)` of `src/sim/sectors.ts`: share of the side's front, as the HQ cuts it (with the sectors on: of the lines its sectors stand on, `Sector.stand`), with an own combat unit within `SECTORS.coverRadiusM` (125 m = half a squad's frontage and the gap its rifles cover, `FRONTAGE`). The lab's own column to the right uses unit positions on its own contact line, the same with the switch on and off |
| sectors (open) | `sectors`, `sectorsOpen` | the side's sectors at the end, and those in state `unmanned` or `thin` |
| 1400 m line covered % (lab) | `coverEnd`, `coverMin` | the lab's own measure: share of the contact line over the whole 1400 m with an own combat unit within 125 m. The contact line: per row of the control field, where "faction 0 west, faction 1 east" fits best; a cell belongs to the side the control field gives it to, else to the side whose nearest capital or settlement is nearer |
| largest gap m | `gapEnd`, `gapEndMax` | longest stretch of that line without such a unit |
| frontage % | `frontageEnd` | share of the 1400 m with an own combat unit level with it (within 125 m along the line) and at most 400 m behind the contact line: a line that stands back still counts here |
| blob % | `blobEnd` | share of the side's combat units within 150 m of its densest point |
| 60 % cover at s | `coverS` | first second at which the lab's cover reached 60 % (the run's length if never) |
| reassign /unit/min | `reassign` | changes of front, task, role or directive place per unit per minute |
| slot jumps /unit/min | `slotJumps` | moves of a unit's formation slot by more than 60 m per unit per minute |
| stuck | `stuck` | units at the end that have not moved 5 m in 30 s, stand over 60 m from their slot and are not in a fight |
| taken, lost, fronts | `captured`, `lost`, `fronts` | places taken, units lost (of those the scenario placed), fronts at the end |
| off map | `offMap` | unit-seconds off the map (must be 0) |
| penetration max>end m | `penMax`, `penEnd` | how deep known enemy combat units stood behind this side's sector lines (deepest over the run, and at the end) |
| lost over the line | `lostOver` | units this side lost beyond the middle line of the map, on the enemy's half (what an attack paid inside the pocket) |
| enemy behind line, sealed | `behindEnd`, `sealed` | enemy combat units behind this side's lines at the end; sealed: none to speak of and no sector open |
| threat at s, reserve fires +s | `threatS`, `reserveS` | first confirmed threat record; seconds from it until the operational reserve first fought |
| counters (2-sided, done) | `counters`, `counterPincers`, `countersDone` | counter-strokes opened, those from both shoulders, those that reached their objective |
| withdrawn front, salient | `trades`, `withdrawals` | whole-front steps back (trade space), salients taken back before a pincer closed |
| pincer seen | `pincersSeen` | times this side recognised an enemy pincer |
| pincer closed at s (caught, escaped) | `closedS`, `caught`, `escaped` | when this side's pincer closed; enemy units inside the triangle of the two tails and the junction then, and those that had been inside at the order and were out |

Switches for `--ab` in this family: `SECTOR_AB=off` (sectors and all above), `SECTOR_AB.axes`, `SECTOR_AB.pincer`,
`SECTOR_AB.oneChooser` (fronts hold while the HQ runs an operation), `SECTOR_AB.shoulders` (shoulder parties and the
neck halt), `SECTOR_AB.pin` (pinning party of a pincer), `SECTOR_AB.rings` (inner / outer ring on closure),
`SECTOR_AB.exploit`, `SECTOR_AB.pockets` (all-round defence and break-out of a cut-off body), `SECTOR_AB.ownsPlaces`
(no garrison for a town a sector holds), `DRAWN_AB.arrowParty` (the player's arrow as a party), `DEFENCE_AB=off` (the defender's ladder), `DEFENCE.opByThreat=off` (reserve at `opShare` always). An
ordered axis or pincer of a scenario goes in as an assault (`press`). `LAB_CMD_DEBUG=1 npm run lab -- <scenario> --n 1`
writes to stderr, every 20 s and per side, its operations, axis tasks with their party (posture / mode / reason,
where its line is), reserves, confirmed threats and free force, and at the end the reassignments by cause
(`task none>sector`, `role line>garrison`, ...).

Scenario options of the family (scripts/lab/command/scenario.ts): `placeOwners` ({"v0_2": 1}: a village of the west
column is East's, which makes a salient) and `orders` ([{side, atS, kind: "axis" | "pincer", from, from2, to, share}],
metres from the middle of the map: a scripted operation of that side's HQ, opened with `sectorAxis.openSingle` /
`openPincer`). Groups `axis` (axis-vs-line, axis-2to1, axis-river) and `pincer` (pincer-vs-salient, pincer-2to1,
pincer-vs-counter). Switches: `--ab DEFENCE_AB=off`, `--ab SECTOR_AB.pincer=off`, `--ab SECTOR_AB.axes=off`
(a switch is global: it turns the mechanism off for BOTH sides). Run the groups one at a time with A/B (each
variant doubles the time).

Each key exists as `<key>0` (west), `<key>1` (east) and `<key>` (their mean) for `expect`, sweeps and
`--json`. `LAB_CMD_DEBUG=1 npm run lab -- <scenario> --n 1` prints each HQ's directive, home threat
and every front's order, posture, reason and units at the end of the run.

### Family "supply"

Ground (`supply/arena.ts`): level country as long as the furthest front needs. Faction 0's capital
(the stock, kept full) stands on a west-east main road; a front off the road gets a spur; `river:
"bridge"` puts a river with no ford `riverX` m east of the capital, so the road's bridge is the only
way over. Places in a scenario are metres from the capital (`x` east along the road, `z` across).

The run (`supply/run.ts`, lifted from `tests/supplyPlan60.test.ts`): every unit thinks and moves by
the sim's own unit executor (trucks: `thinkConvoyTruck`; squads hold the place the lab gave them and
walk to a truck to rearm as in a game), weapons fire, and once a second `convoySecond` and
`drawSecond` run. No HQ, no front planner, no production: fronts stand where the scenario puts them.
`burnPerMin` on a front takes that share of a full load from each of its units every minute (a fight
that goes on). The army scale is the shipped one, because truck load, hand-over rate and the area cap
scale with it.

| Column | Metric keys | Meaning |
|---|---|---|
| trucks out peak (worst) / mean | `outPeak`, `outPeakMax`, `outMean` | trucks driving to a front or standing at it with cargo |
| delivered (loads), used up, deliv./used | `delivered`, `loads`, `burned`, `supplyRatio` | cargo handed to front units, the same in truck loads, cargo the fronts used up, their ratio (below 1: the fronts run down) |
| at 80 %+ end / lowest % | `fedEnd`, `fedMin` | share of front units at or above 80 % ammunition at the end, and its lowest value from second 60 on |
| mean ammo end / lowest % | `ammoEnd`, `ammoMin` | mean ammunition of the front units |
| worst front % | `worstFrontAmmoEnd` | the mean ammunition of the worst-off front at the end |
| empty % | `emptyEnd` | share of front units below the rules' `rearm_below` (out of the fight) at the end |
| at a mouth peak (worst) | `mouthPeak`, `mouthPeakMax` | most vehicles standing within 150 m of a crossing mouth at one time |
| idle with cargo mean / end | `idleMean`, `idleEnd` | trucks unloading with cargo that handed nothing over for 30 s |
| first hand-over s | `firstS` | game second of the first hand-over |
| trucks lost / astray, units lost | `trucksLost`, `trucksAstray`, `unitsLost` | `trucksAstray` (neither alive on the map nor lost) must be 0 |

6.0 stage D adds a second table per run, "the supply network": `cutS` / `interdictedS` (seconds the worst-off
mission's ground was cut / interdicted), `sentCutPeak` (trucks on the way to a mission no route reaches),
`pocketUnits` / `seal` / `sealedAtS`, `dumps` / `dumped` / `lostCargo`, `reachStart` / `reachEnd`
(`supplyNet.reach`: what can be brought / what the party uses in contact), `routeEndM` (the feed route's length
at the end), `ratioHalf1` / `ratioHalf2` (delivered / used in each half). New scenario keys: `river:
"two-bridges"` + `bridge2Z`, `blowAtS` (the main road's bridge is blown), fronts `party`, `advanceM`,
`advanceFromS`, `advanceSpeed` (an arm that moves; its units carry an axis intent), enemy `atS`, `lineM`,
`ringM`, `gapDeg`, `closeAtS`. Scenarios (`scenarios/supply/network.json`): `supply-cut-road`, `supply-pocket`,
`supply-arm-advance`, `supply-arm-culminates`, `supply-detour`. Switches: `SUPPLY_AB.byMission`, `.dumps`,
`.consumption`, `.handover`, `.interdiction`, `.field`, `.inSupply`, `.network`; tables `SUPPLY_NET`,
`SUPPLY_FEED`, `SUPPLY_PLAN`. `LAB_SUPPLY_DEBUG=<file>` appends one line per mission and the trucks' states
every 60 s. The lab's enemy is the sim's own: a line or ring put by a scenario shoots at trucks and shifts.

In a fight that goes on, units go to rearm only below `rearm_below` (8 %) and leave at `rearm_until`
(45 %), so the share at 80 % is low by design there: read `empty %`, the mean ammunition and
`deliv./used`. The planner's levers for sweeps: `SUPPLY_PLAN.reserveLoads`, `SUPPLY_PLAN.unitsPerTruck`,
`SUPPLY_PLAN_AB.needCap=off` (5.2: every truck goes), `logistics.crowd_penalty`.

What these two families do not simulate: production and income (frozen or absent); in "command" no
supply at all; in "supply" no HQ (a front never moves, and nobody deals with an enemy party at a
crossing), no fire on the burning fronts (a unit in a firefight takes nothing from a truck in the
game: the lab's burn does not set that state), no town stocks nearer the front, no losses of trucks
to raids. Sizes are capped (320 units command, 480 supply) to keep a run in seconds.

## The one long run

`npm run release:check` is the only long run and is for the last check before a release. No lab
command starts it. Today it is the whole-war gate: quickwar preset `full`, five games as shipped,
each to 3000 s (`scripts/lab/start.mjs`, `scripts/quickwar/presets.ts`).

These older long-running scripts still exist as separate programs and are to be merged into
`release:check`: `scripts/soak.ts`, `scripts/lab30/anomaly.ts`, `scripts/challenge.ts`,
`scripts/perf.ts`. Do not use them as a working loop.

## Older lab documents

These record results of earlier rounds. The long runs they describe are pre-release only:

- [BALANCE_LAB.md](./BALANCE_LAB.md) (Chinese): balance rounds 1.0 to 2.2.
- [STRATEGY_LAB.md](./STRATEGY_LAB.md): operation statistics and AI rounds to 3.0.
- [CHALLENGE_LAB.md](./CHALLENGE_LAB.md): scripted strategies against the AI.
- [DEBUG_LAB.md](./DEBUG_LAB.md): anomaly detection in whole wars.
- [COMMAND_V2.md](./COMMAND_V2.md) section 6: verification by soak and strategy runs.

Several scripts those documents name were removed in 5.2 (for example `scripts/lab/war22.ts`); the
documents say so where they cite them.
