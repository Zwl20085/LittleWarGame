# Labs: how numbers and behaviour are checked

Rule (owner, 2026-12-23; `V6_DESIGN.md` section 8, item 6): **no lab needs a long run.** A check that
takes minutes of wall time is not a lab. A long run exists only as the last check before a release.

This file describes the tools as they stand on 2026-12-24 (the supply family: after the stage D review round). The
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
| attacking % of unit-time, home guard %, idle % | `attackShare`, `guardShare`, `idleShare` | of the armed mobile units' time, sampled every second (commanders and trucks left out): in a party (axis, counter-stroke, shoulder, holding attack, arrow) or free in a front that pushes; at the capital (garrison role); and IDLE: no mission through the door (no intent), line role, in a front that does not push. Broken units and units under a standing order are in none of the three |
| ops opened: main, holding, probe | `mainsOpened`, `holdingsOpened`, `probesOpened` | the HQs' own operations over the run, both sides (hqOps.ts) |
| own pocket: largest sealed, at s | `pocketMax`, `pocketSealedS` | the largest sealed pocket of this side's troops (armed units) the supply field listed, and when one of 3+ was first sealed |
| pocket: rings, break-outs, reliefs, prisoners | `pocketRings`, `pocketBreakouts`, `reliefs`, `prisoners` | what the HQs did about their pockets (both sides' count) and the squads each side lost as prisoners (stats) |
| pincer seen | `pincersSeen` | times this side recognised an enemy pincer |
| pincer closed at s (caught, escaped) | `closedS`, `caught`, `escaped` | when this side's pincer closed; enemy units inside the triangle of the two tails and the junction then, and those that had been inside at the order and were out |

Switches for `--ab` in this family: `SECTOR_AB=off` (sectors and all above), `SECTOR_AB.axes`, `SECTOR_AB.pincer`,
`SECTOR_AB.oneChooser` (fronts hold while the HQ runs an operation), `SECTOR_AB.shoulders` (shoulder parties and the
neck halt), `SECTOR_AB.pin` (pinning party of a pincer), `SECTOR_AB.rings` (inner / outer ring on closure),
`SECTOR_AB.exploit`, `SECTOR_AB.pockets` (all-round defence and break-out of a cut-off body), `SECTOR_AB.ownsPlaces`
(no garrison for a town a sector holds), `DRAWN_AB.arrowParty` (the player's arrow as a party), `DEFENCE_AB=off` (the defender's ladder), `--set DEFENCE.opByThreat=true` (reserve sized by the threat;
the default is off since the 8-seed comparison: with it on the defender of axis-vs-line ended 264 m deep and lost
19.8, with it off 203 m and 14.4), `--set DEFENCE.frontsHoldLevel=0` (fronts attack whatever the threat),
`--set DEFENCE.outweighRatio=...`, `SECTOR_AB.ops` (the operations budget of hqOps.ts: several operations, massing,
holding attacks, probes, the reserve taking the rest, support weapons, shoulders by pressure, the relief of a pocket;
single numbers: `--set HQ_OPS.restToReserve=off`, `HQ_OPS.massRatio=...`), `--set HOME.missionGuards=off` (the home
guard as before 6.0: mission units recalled on the wide alarm, every MG, no screen by the line).

Scenario keys of this round: `"midWar": true` (the two-sided match is not read as the end-game duel: `FOCUS_AB`
duelLeader / duelHome off for the run, so nobody contracts onto its capital and nobody is the finisher), and
`"passive": true` on an army (a standing hold-here order on its units; the lab lifts it when most of the body is
in a sealed pocket, and its HQ commands the pocket from then). `LAB_CMD_DEBUG=1` also prints the home guard's state
(`home[...]`) and, in `counts:`, why the HQ opened nothing (`axisIdle:threat / max / noForce / noPick /
homeAlarm / directive:<kind>`, `axisRefused:noSuperiority`).

**Running the family.** Two commands, each under 120 s on two threads at the default two runs:
`npm run lab -- axis line` (8 scenarios, about 85 s) and `npm run lab -- pincer terrain` (6 scenarios, about 75 s).
Budgets are 15 s a scenario except `axis-vs-line` (18 s: the first scenario of a command pays about 3 s of warm-up;
alone it takes 12 - 13 s) and `river-line` (18 s: 160 units at a river; stage D's supply field costs about 1.5 s a
run). For 8 seeds run one scenario a command: `npm run lab -- axis-vs-line --n 8 --ab DEFENCE_AB=off` (about 90 s).

**What the arena does to the numbers.** A match of two sides is a duel for the endgame rules: the side a little
ahead is the "finisher" and its fronts go for the enemy capital, and the trailer's directive is `contract` (it
opens no operation at all: `axisIdle:directive:contract` was 45 of 104 HQ looks on `line-equal-lines`). That, and
not a want of superiority, was most of the "15 % attacking" of that scenario; `line-equal-war` is the same armies
with `midWar`. The capitals stand 1,050 m behind the lines: the home guard held 12 - 19 of 80 units (every MG)
until 6.0's rule (an enemy our manned line stands in front of is not the capital's threat; mission units only on
the alert; a third of the crew weapons at most): now 4 - 9 % of unit-time, the standing garrison and the diggers.
`pincer-pocket` and `pocket-held` are the scenarios with a real pocket. `pocket-held` gives the larger one only in
some seeds (a sealed pocket of 15 - 16 in 1 of 6; 0 - 3 in the others): West's arms are parties that fight the
body in their way instead of passing it, so the pincer closes late or not at all.

The machine: wall times and budgets were measured at a load average of 2 - 3; with other labs running beside it
(load 12 - 14) the same scenario takes 2 - 3 x as long and reports OVER BUDGET. Compare a switch on / off in two
runs one after the other, not against the budget.

 An
ordered axis or pincer of a scenario goes in as an assault (`press`). `LAB_CMD_DEBUG=1 npm run lab -- <scenario> --n 1`
writes to stderr, every 20 s and per side, its operations, axis tasks with their party (posture / mode / reason,
where its line is), reserves, confirmed threats (strength : ours : ours with reserves), free force, units over the
middle line that no mission sent, own pockets and pocket parties, and at the end the reassignments by cause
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
`supply-arm-advance`, `supply-arm-culminates`, `supply-detour`. Switches: `SUPPLY_AB.dumps`,
`.consumption`, `.handover`, `.interdiction`, `.field`, `.inSupply` (`.byMission` and `.network` were deleted with
the code they chose); tables `SUPPLY_NET`,
`SUPPLY_FEED`, `SUPPLY_PLAN`. `LAB_SUPPLY_DEBUG=<file>` appends one line per mission and the trucks' states
every 60 s. Steps 3 to 5 add: columns `ammoP10/50/90` (ammunition of the live front units at the end),
`prisoners`, `haltedS` / `haltedAtS` / `givenUpAtS` / `advancedM` (a party blocked by supply; the lab plays the
operation's reaction: it stops advancing); "used up" now also counts what the weapons fired; scenarios
`supply-in-contact` (a real enemy 100 m in front) and `supply-pocket-breaks`; switches `SUPPLY_AB.states`,
`.surrender`, `.culmination`, `.retreat`, `.carriers`, `.leadDump`, `.economy`; tables `SUPPLY_STATE`,
`SUPPLY_ECON`. The whole family (15 scenarios, 2 runs) takes about 95 s; if it grows past 120 s run it as
`npm run lab -- network` (the stage D scenarios; a group is a scenario file) and `npm run lab -- supply-bridge-300 supply-contested-bridge supply-open-300 supply-two-fronts supply-long-3km supply-sustained-near supply-sustained-1km supply-sustained-mixed`, or with `--n 1`.
The lab's enemy is the sim's own: a line or ring put by a scenario shoots at trucks and shifts.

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

6.0 stage D, the remainder. Supply: `supply-guns-in-contact` (MG, mortars and howitzers in a fight that goes on) and
the column "lowest ammo guns / MG / rest %" (`gunsMin`, `mgMin`, `footMin`: the lowest mean over the run from
second 60). Command: scenario keys `realSupply` (ammunition is not put back every second), `startAmmo`, and
`production` (nothing is paused and the treasuries are not put back); columns "axis blocked by supply s / ended so"
and "M income /min | supply M /min (share %) | produced | ammo % | stock SP | M left". Scenarios `axis-runs-dry`
(the real HQ with an arm that culminates) and `economy-supply` (about 13 s a run: over the 15 s budget with a
variant; run it alone: `npm run lab -- economy-supply --n 1 --ab SUPPLY_AB.economy=off`). Switches
`SUPPLY_AB.budget`, `.posture`, `.works`. The supply family is run in two commands (each under 2 minutes):
`npm run lab -- network` and the other seven scenarios by name (above).

The review round (2026-12-24). `supply-guns-in-contact` is now 8 sim minutes with `budgetS` 25 (measured 13 to 18 s
a run; the reason: a battery's ammunition only settles after the opening, and the first version's fight was over
after two minutes, so its "lowest" was the opening and nothing else): 44 enemy squads arrive every minute, front
keys `mortarBackM` / `howitzerBackM` put the batteries where crews site them, columns "guns lowest at s | last 120 s
guns / MG %" (`gunsMinAtS`, `gunsLate`, `mgLate`). Switches `SUPPLY_AB.batteries` (mortars and howitzers of a front
are a mission of their own) and `.byBurn` (hand-over rate by the weapon's use); table keys `SUPPLY_FEED.burnMul`,
`.batteryStandoffM`, `.batteryMinUnits`. Sweep: `npm run lab:sweep SUPPLY_FEED.burnMul --values 1,1.3,2 --n 2
supply-guns-in-contact`. Command: scenario key `startStock` (0..1: every own stock starts at that share of its cap,
so that the supply spend measured is use and not filling); `economy-supply` is 150 s with `startStock` 1 and
`budgetS` 20 (11.6 to 19 s a run: the real HQ, production and convoys of two armies).
