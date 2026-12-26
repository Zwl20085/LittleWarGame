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
| `npm run lab:production` | 22 small checks of unit production: see "Production cells". |
| `npm run test:fast` | Unit tests without the files named in `tests/slowFiles.json`. |
| `npm run typecheck` | `tsc --noEmit`. |

`npm run quickwar` plays whole wars at reduced size (`scripts/quickwar`): see "Whole wars and the war recorder". It is
not part of the lab and is not needed for day-to-day work.

## Scenario families

A scenario is a short experiment that belongs to one **family** and has a wall-time budget
(`budgetS`, at most 30 s; `scripts/lab/core/family.ts`). The lab exits with an error when a scenario
runs over its budget or, on the shipped data, leaves its `expect` bands.

| Family | What runs | Code | Scenario files | Runs, budget |
|---|---|---|---|---|
| combat | two sides fight on a small field | `scripts/lab/battle/` | `scripts/lab/scenarios/*.json` | 24 runs, 5 s |
| movement | columns cross a map by the sim's movement step | `scripts/lab/movement/` | `scripts/lab/scenarios/movement/` | 4 runs, 5 s |
| breakthrough | one local attack of battle groups under `sim.step` | `scripts/lab/breakthrough/` | `scripts/lab/scenarios/breakthrough/` | 4 runs |
| supply | fronts short of ammunition, one stock, a truck fleet, the sim's convoy logic | `scripts/lab/supply/` | `scripts/lab/scenarios/supply/` | 2 runs, 15 s |

A new family is a folder with a `family.ts`, one line in `scripts/lab/families.ts` and scenario files
in `scripts/lab/scenarios/<name>/` (the folder must not exist before the family does: the lab reads
every folder there as a family). Add the folder to `scripts/lab/tsconfig.json` too.

```
npm run lab -- supply                        # all supply scenarios (about 1 minute)
npm run lab -- bt-g3 --n 1                   # one scenario, one run
npm run lab -- arbiter --ab ARBITER_AB=off   # the same seeds with and without a switch
npm run lab:sweep -- SUPPLY_PLAN.reserveLoads --values 1,2,4,8 --n 1 sustained
npm run lab:list -- movement supply
```

A scenario's `expect` bands in the supply family hold only invariants (no unit off the map, every
truck accounted for, nobody lost where there is no enemy), not opinions about balance.

### Grenades and rocket launchers (family "combat", 6.0 stage E)

Files `scenarios/grenades.json`, `scenarios/rockets.json`; code `src/sim/rounds.ts`, `closeAssault.ts`, `rocketTeam.ts`. Side keys:
`launchers` (rifle squads with a launcher; -1: one in three), `nades` (grenades at the start; -1: full), `suppressed` (0-100 at the start).
Switches: `ROUNDS_AB` (`on`, `grenades`, `rockets`, `closeDefence`), `ROCKET_AB` (`ambush`, `stay`, `fetch`, `works`). The open-field `infantry`
scenarios hardly ever reach grenade range (switching grenades off changes nothing there), so the two `nade-*` scenarios start 45 m apart.

```
npm run lab -- nade-trench --n 48 --ab ROUNDS_AB.grenades=off
npm run lab -- nade-defence --n 48 --ab ROUNDS_AB.closeDefence=off
npm run lab -- rockets --ab ROUNDS_AB.rockets=off
```

### Family "movement"

Columns cross a level map with one crossing at its middle (`scripts/lab/movement/arena.ts`): map `bridge`, `ford`,
`stretch` (a bridge and a ford stretch), `junction`, and (6.0 stage E) `pontoon`: a river with no road over it and
one engineer pontoon of one lane. `riverM` sets the river's width (the deck is that + its banks).

A group has `units`, `from`, `to` (m from the middle), and for the crossing arbiter's rows
(`src/sim/crossingArbiter.ts`): `party` (a number: the units cross as one party, as a battle group does), `player` (under a
player's move order), `retreat` (falling back), `convoy` (its supply trucks are loaded and ask for a pass as
`convoy.ts` does), `hold` (stands on `from`, never ordered: a block), `startS` (ordered this late).

Columns added in stage E: `max queue at a door` (the most units waiting at one bank of one crossing,
`crossingStatus`), `waited s` (unit-seconds held by the arbiter or a truck pass), `stopped on deck s`
(unit-seconds standing over the water), `closest on deck m` (two men or two vehicles; and any two units: a squad
beside a tank in the next lane is near by design), `last in s` per row of the queue.

```
npm run lab -- movement                          # all 15 scenarios, about 35 s
npm run lab -- arbiter --ab ARBITER_AB=off       # the five arbiter scenarios with and without the door
npm run lab -- arbiter --ab ARBITER_AB.farBlock=on   # the far-mouth rule (ships off)
npm run lab -- movement --ab LANE_KEEP_AB=off    # the deck spacing fix of column.ts
```

Towed guns (6.0 stage E step 2, `src/sim/tow.ts`; `scripts/lab/scenarios/movement/tow.json`): `tow-move` (six anti-tank
guns, 1,200 m of road: 87 s limbered, 431 s with `--ab TOW_AB=off`, by hand), `tow-howitzers` (98 s against 371 s).

Switches: `ARBITER_AB` (`on`, `storm`, `priority`, `farBlock`, `oneLane`, `party`, `legLanes`, `reweigh`),
`LANE_KEEP_AB.on` (column.ts), `DECK_LANE_AB.exitSide` (deckLane.ts), `STORM_GATE_AB.on`.

Measured (4 runs, mean; "off" = `ARBITER_AB=off`, the state before stage E):

| scenario | all in s, as shipped / off | max queue | waited s | stopped on deck s | closest, one class m, shipped / off | what it shows |
|---|---|---|---|---|---|---|
| long-deck-two-way (124 m deck, both ways) | 72 / 72 | 0 | 0 | 0 | 2.0 / 2.0 | two lanes: the door holds nobody |
| party-then-trucks | 135 / 132 | 20 / 0 | 1396 / 1097 | 0 | 8.7 / 8.7 | the party's men first (first in 72 s against 24 s: its tanks wait for them), trucks behind |
| retreat-against-advance (pontoon) | 115 / 103 | 18 / 0 | 710 / 0 | 0 | 6.2 / 2.0 | vehicles alternate (never both ways on the one lane; off: two meet 1.1 m apart on it); the advancing trucks wait for the ten retreating vehicles (last truck 115 s against 74 s). Without the rows (`ARBITER_AB.priority=off`) the retreat is over at 131 s, not 91 s |

**The far-mouth rule ships off** (`ARBITER_AB.farBlock`). Two scenes look for a jam it would prevent:

| scenario | all in s, rule off / on | first in s | stopped on deck s | finding |
|---|---|---|---|---|
| deck-blocked-far-side (six squads stand in the far mouth 90 s) | 126 / 174 | 26 / 116 | 0 / 0 | off: the column passes the standing squads |
| deck-jam-two-way (eight tanks two abreast in the far mouth 150 s, columns from both banks) | 175 / 186 | 25 / 25 (median 58 / 146) | 0 / 0 | off: both columns drive round the tanks; nobody is ever stopped on the deck |

In the movement step a unit that stands does not stop the units behind it (they go round it), so a jammed far mouth
never gridlocks a deck and the rule only costs the time the block lasts. With the rule on, the release is at once and in
a stream (first unit in 26 s after the block leaves, the same as from a standing start); the 48 s are the walk from
the hold area, which the units did not make while they were held. The rule is kept behind its switch for the day
standing units block a road; `tests/crossingArbiter60` tests it switched on.

The ten older scenarios are within 2 % of their times before the arbiter (stretch-foot-120: 244 -> 247 s, from the
deck spacing fix; the door holds nobody there: queue 0).

### Fires: what the artillery does (group `fires`, family combat)

`"fires": true` in a scenario adds two tables (`scripts/lab/core/fires.ts`, read only): kills by arm (`artyKills` and
its error `artyKillsSe`, `kill_mortar`, `kill_howitzer`, `artyDamage`, `gunShare`, `killsPerMin`) and the time
budget of the mortars and howitzers (`mortar_moving`, `_dry`, `_setup`, `_empty` = no target in range, `_blocked`,
`_refused` = target too near friends or not worth a shell, `_waiting`, `_reloading`; the same for `howitzer_`), with
shells, hits, damage and kills a shell, and SP a gun a minute. Other keys: `spacingM` on a combat side (interval of
the squads on its line).
`npm run lab -- <scenario> --seed0 4 --n 4` runs seeds 4 - 7: cut a long seed set into pieces under 120 s.

| Scenario | What it is |
|---|---|
| `fires-assault-both`, `-attacker`, `-defender`, `-none` | 29 units assault a trench line; guns on both sides, one, neither |
| `fires-v-massed`, `-spread`, `-trench`, `-moving` | 4 mortars and 2 howitzers against 12 squads 12 m apart / 40 m apart / dug in / walking |

`npm run quickwar -- smoke --fires` prints the same tables for a war: 20 - 50 kills, so its share is good to +-6 to 11
points. A lab's artillery share is not a match's: the armies start near contact and the ground is level.

### Family "supply"

Ground (`supply/arena.ts`): level country as long as the furthest front needs. Faction 0's capital
(the stock, kept full) stands on a west-east main road; a front off the road gets a spur; `river:
"bridge"` puts a river with no ford `riverX` m east of the capital, so the road's bridge is the only
way over. Places in a scenario are metres from the capital (`x` east along the road, `z` across).

The run (`supply/run.ts`, lifted from `tests/supplyPlan60.test.ts`): every unit thinks and moves by
the sim's own unit executor (trucks: `thinkConvoyTruck`; squads hold the place the lab gave them and
walk to a truck to rearm as in a game), weapons fire, and once a second `convoySecond` and
`drawSecond` run. No HQ, no force plan, no production: the bodies stand where the scenario puts them.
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
`advanceFromS`, `advanceSpeed` (an arm that moves; its battle groups carry an attack task), enemy `atS`, `lineM`,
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

What this family does not simulate: production, income, a HQ (a body never moves unless the scenario says so, and
nobody deals with an enemy party at a crossing), fire on the burning fronts (a unit in a firefight takes nothing from a
truck in the game: the lab's burn does not set that state), town stocks nearer the front, trucks lost to raids. Size is
capped at 480 units to keep a run in seconds.

**The force plans of a whole war** (`scripts/lab/trace/plans.ts`, not a lab scenario: about one wall second per game second
on a busy machine): `node scripts/lab/trace/plans.mjs [--seed 7] [--until 600] [--every 20] [--dump FILE]` prints what each
side's plan does and why it has no operation, and saves the plan's inputs; `--replay FILE [--why] [--account] [--churn]` runs
the force plan over the saved inputs in seconds, so a change of the plan is judged on the same inputs.

**A piece of the line cut out** (`scripts/lab/trace/salient.ts`, not a lab scenario: about a minute of CPU for 600 s of game): East holds a line
of about four battle groups, `--share` of them in a salient round a town; West has `--ratio` times as many. Both form first (`--settle` s under
`defend`), then West alone is told to advance; nothing is produced.
`node scripts/lab/trace/salient.mjs [--ratio 2] [--seed 0] [--until 600] [--settle 60] [--share 0.4] [--nopincer] [--every 60] [--groups]`.
`RING`: each pincer, whether and when it shut, how many were ever inside and were destroyed inside. `END`: single efforts and pincers begun, shut,
losses of both sides, the share of the ground nearer to one of ours than to one of his. `--nopincer`: single efforts alone, the control.

### Family "breakthrough": the local breakthrough drill

`scripts/lab/breakthrough/` (scenario.ts, run.ts, report.ts), scenarios `scripts/lab/scenarios/breakthrough/ladder.json`.
ONE local attack on 1,200 m of front, forces in the class mix of a war at minutes 6 to 10 (30 defending units; 30, 60
or 90 attacking ones), 300 s, 4 seeds by default. West attacks east. Ground: level, 2800 x 1600 m; each side a column
of three villages 300 m from the middle, one place 650 m deep, the capital at 1,250 m. The defender's line stands at
x +100, the attacker's start line at x -200. The run is `sim.step` itself, frozen (nothing produced,
treasuries and ammunition put back every second; `"realSupply": true` leaves the ammunition alone).

**Cells:** `bt-g3`, `bt-g4` and their `-2to1`, and the establishment cells `bt-e3`, `bt-e4` and `-2to1` (`establishment: true`:
crew weapons per battle group's establishment on both sides, `FORCE_EST`; not comparable with the bt-g figures);
`bt-e4-600` and `bt-e4-2to1-600` run 600 s. Rung 3 (`3`): the defender stands in finished trench bays with a mortar and two howitzers, under
hold-here orders. Rung 4 (`4`): his groups command themselves, with a local reserve. The drill hands the
groups their tasks as the plan would and gives them as the player's (`byPlayer`) only so that the force plan leaves them
alone; because a player's own task is never `outmatched`, the drill sets `EXEC_RULES.playerPresses = false` (groupExec.ts)
at its start, so the rule is measured. Figures per sample and at the end: `infMedian`, `held` (the third foremost infantry
squad: the ground held; "broke through" = 650 m past the line) and `tankLead`. Seeds in pieces: `--seed0 K` (0 allowed); a
run that wrote no results for a scenario ends with exit code 2. `LAB_BT_TRACK=1` adds `track` to each
result: every second, every living unit of both sides (id, class, owner, x past the line, z, hp %, state, fired, target's x,
6.0 phase / role / act as an index into `trackKeys`); about 2 MB a seed, for the split of an attack by step.

**The plan's own battle** (rung 5, key `led`): `bt-led` (1:1) and `bt-led-2to1`, 600 s, on the wide map (2800 x 3200 m). THE FORCE PLAN LEADS
BOTH SIDES and no task is given by hand: East (five infantry groups by establishment, one of armour, one of guns, `FORCE_LED`; a trench
line of 3 km) is told `defend` and keeps the reserve its plan keeps; West has the same (x ratio) and chooses its place itself. For what an
attack costs against a live reserve and what counter-attacks do; not comparable with the cells above, `held` is over the whole line.
`plans` in results.json: both plans' operation, break-in, counter and groups (a row where they changed and every 5 s), the worth lost and
who stands past the line; `tanks`: tank-seconds with an enemy in range and how many of them without own rifles within 200 m, by row and
phase. One run takes about 50 s at 1:1 and 70 s at 2:1 on a busy machine: over the 30 s budget, so run it with `--nocheck`.

HOW A CHANGE IS JUDGED in the drill: on the four establishment cells (bt-e3, bt-e4 and both at 2:1), 12 seeds each, paired by
seed against the base state: the mean difference with its standard error for ground held, attackers lost and defenders
lost, plus break-throughs. Clear = more than two errors better in one of them and none clearly worse; a mean of 12 seeds
on one cell moves by some 30 m by chance and decides nothing. `scripts/lab/breakthrough/judge.py BASE STATE...` prints it
from the results files (`LAB_JUDGE_ROOT/<STATE>-s<K>/<cell>/r/results.json`).

Every layer is also a scenario key (`trenches`,
`defArty`, `defLive`, `defReserve`, `gather`, `neighbours`, `atkArty`), so one layer can
be switched by itself; `--ab` / `--set` work as in every family.

**Sensors** (read only; sampled every second, series every 2 s):
- the funnel per attacking unit, with times: present, assigned, on its way, formed, over the start line, within 400 m,
  in range, has a target, fires, enters the line, past it, at a place; and for the units that went no further the
  reason, in unit-seconds;
- why a unit short of the line is not going forward, first match: routing, pinned, the movement layer's wait
  (`goalState`: halt, column, queue, setup, stall, stopped, blocked), its task forming, its party's `holds`, on its slot
  while the party's line stands (posture / mode / reason), its front's state, its status. Before " | ": who owns it;
- every goal jump over 60 m with who made it (`file:line` of the caller of `moveTo`, by an accessor on `Unit.dest`),
  changes of owner;
- lead, median and tail of the attack, its width, units firing at once, the local strength ratio in 100 m cells of the
  contact line against the nominal one;
- morale, suppression, rout events with place and cause, damage by class (the war recorder);
- the defender: threat recognised, reserve moves / fires, units shifted into the lane, the gap in its line (width,
  seconds open) and who went through; what the second echelon and the HQ did in the 90 s after the gap;
- the states of the attacker's axis tasks and of the defender's ladder as time lines (with no task: the directive,
  the side's own threat and press level, the home alarm); every axis task from order to end: units, when it went
  active, how the HQ's log says it ended (`taskEnds.csv`);
- the party's ordered line, the median slot and the control map's contact line against where the units are
  (`partyX`, `slotX`, `contactX` in the series).

**Output:** the result table, and in `LAB_BT_OUT` (default `.probe/6.0/breakthrough`) `/<LAB_BT_NAME or the first
scenario>`: `report.html` (Chinese: the ladder table, an automatic summary, per scenario a top-down film strip every
20 s, the funnel, the stop reasons ranked, the charts, the time lines) and `ladder.csv`, `funnel.csv`, `reasons.csv`,
`series.csv`, `jumps.csv`, `jumpsBy.csv`, `tasks.csv`, `taskEnds.csv`, `routs.csv`, `damage.csv`, and `results.json`
(everything; with `LAB_BT_APPEND=1` a later command adds its rows to the same report, so a ladder can be run a rung a
command). One run takes 15 - 30 s; a rung of 4
seeds about a minute on two threads: `LAB_BT_NAME=ladder npm run lab -- breakthrough --nocheck`.

## Production cells

`scripts/lab/production/`: 22 small checks of unit production, written from the rules (`BALANCE_SPEC.md` 2.3, 2.4) and
not from the code. Each guards one thing a player would notice. Run them after every change to production, the steward,
the weights, supply buying or the battle groups' establishment. They test the working tree as it stands.

```
npm run lab:production                    # all of them, one line a cell; exit code 1 when one fails
npm run lab:production -- 5 6a            # cells by the start of their name
npm run lab:production -- --jobs 1        # one at a time (default: all threads but two)
npm run lab:production -- --list
```

A line reads `PASS|FAIL cell seconds | figure (limit); ...`; a `!` stands before each figure outside its limit. A
cell takes 2 - 40 s, the three wars (10a - 10c) 40 - 100 s each on a busy machine.

| Cell | Guards | Limits |
|---|---|---|
| `1-income` | More munitions never give a smaller army or fewer tanks; a poor side still fields an army; dear units do not take all M while manpower idles. 5 - 30 M/s, 600 s | fall of population <= 5 %, of tanks <= 1; at 5 / 8 / 11 M/s at least 330 / 420 / 500 population; units under 100 M get >= 33 % of the M while P idles |
| `2-cap-losses` | At a full cap losses are made good and tanks come; a quiet war fills the cap with the planned army | losing 20 and 50 population a minute: cap used >= 90 %, tanks >= 35 % / 60 % of the plan; quiet: >= 95 %, >= 60 % |
| `3-steward` | The steward goes to the share that is short, from every corner; locks hold | the short share >= 50 %; end splits <= 15 points apart |
| `3b-opening` | The opening stock runs out in two minutes while towns just taken lack shells: no labour in logistics that the M cannot pay supply for; manpower is raised in time | <= 3 points of idle labour (mean of 300 s); mobilised >= 35 % at 90 s; army at 300 s >= 95 % of a split held at 50/35/15 |
| `3c-opening-slots` | From second 0 the slots work although AT guns and tanks are locked; the tanks still find room when they unlock | MGs on order or standing at 20 s >= 90 % of their number; tanks at 600 s, 25 M/s, >= 60 % of the plan |
| `4-manual` | The player's own order comes first for money and room; it can be taken back; staff engineers do not go before it | 1.5 x the time its price needs; 20 s at a full cap; exact refunds; 0 engineers before it |
| `4b-cancel` | One cancelled order of the automatic is one unit fewer, of that type only; losses are still replaced; touching the type forgets it | 1, 2, 3 fewer after 1, 2, 3 cancels (within 0.6); 5 lost are back in 120 s |
| `5-settings` | More weight never means fewer; the same value changes nothing; set-up choices, doctrines and presets are legal and differ; trucks never below the convoys' need; the reset restores the automatic | nearest two >= 4 % of the population apart; reset within 0.5 % |
| `4c-cancel-later` | One order of the automatic cancelled costs one unit, not the type | after 1,100 s at 15 M/s every type within 10 % of the population of the same side without the cancellation |
| `5b-idle` | A side whose HQ wants fewer infantry (mechanized) does not leave its barracks idle with the manpower in hand. Generated map, scale 36 | from 60 to 150 s at most 30 s with 2500 P, a tenth of the room and a barracks slot free |
| `5c-plan-first` | The same side: what it builds beyond its plan takes neither the labour nor the room from the tanks. 300 s | tanks at 300 s >= 24; manpower gets no more labour than munitions |
| `6a-replace` | All engineers, or six tanks, lost at one blow come back | 120 s, 240 s (one unit of rounding allowed) |
| `6b-trucks` | A lost truck fleet comes back while the convoys ask for it | 150 s |
| `7-after` | Cap below the army, city lost and back, siege, home alarm: production, research and investment go on afterwards | none disbanded; exact refunds; orders within 5 s, roll-out within 10 s |
| `8-supply` | Supply and works go on while a tank is saved for. 8, 14, 20 M/s | >= 70 % of the supply needed is bought; 50 M is free at least every 90 s |
| `8b-gates` | What is finished comes out of the capital while the opening stock is spent. Generated map, scale 36, 180 s | wait at the gate: mean <= 12 s, longest <= 45 s |
| `8c-gates-enemy` | An enemy squad at a gate of the capital, among its defenders, does not hold back what is finished; a superior army does. Generated map, 180 s | >= 90 % of what comes out without him; none at his gate; 0 before the army |
| `9-groups` | What is built finds a battle group; no infantry group without a squad | none alone after 60 s |
| `10a-1v1`, `10b-2v2`, `10c-4sides` | Every side builds; the same seed gives the same state twice. 180 s | >= 10 units a side; equal hash |
| `11-speed` | Cost of the scheduler, two sides of 300 units; runs alone, last | <= 6 ms a second of game |

What they do not cover: the clicks on the screen (the presets are applied with the commands the production bar issues:
keep `press` in `cells.ts` in step with `ui/production.ts` `applyPreset`), road and bridge repair as real jobs (only
whether the M is free), and whole wars at the shipped scale (`5b-idle`, `5c-plan-first` and `8b-gates` play its first minutes; `10a` - `10c` run at army scale 10, with four sides at 5; the other cells use
the shipped 36). The population limits of `1-income` were set from measurements on 2026-12-25, not from a rule; so were those of `5b-idle` and `8b-gates` on 2026-12-26
(with two gates the mean wait was 32 - 35 s and the longest 84 - 89 s, with seven 8 and 38).

## Whole wars and the war recorder

`npm run quickwar -- [preset]` plays whole wars at the size of a preset (`scripts/quickwar/presets.ts`: `smoke` one shipped
game to 300 s, `quick`, `full`). Since 6.0 every quick war is **recorded** (`scripts/lab/record/`), and so are combat and
command scenarios on request (`npm run lab -- <scenario> --record`, or `"record": true` in the scenario; not `mode: range`).

The recorder listens where damage is applied (`World.tap`, `src/sim/warTap.ts`: null in the game, one check a call) and
samples every unit once a second. It only reads: a war with and without it ends in the same state
(`tests/warRecord.test.ts`; `hash` in `--json` is the end state's hash). Cost: 2 to 3 % of a war's time.

```
npm run quickwar -- smoke                             # summary, casualty matrix, table per class; files
npm run quickwar -- smoke --show dps,time,chance      # other tables in the terminal
npm run quickwar -- quick --seeds 3,5,7 --ab "weapon.mortar_shell.damage*=0.8"   # A/B: tables of A, then A > B; compare.html
npm run quickwar -- compare RUN_A RUN_B [--show ..]   # two earlier runs (their folders; RUN#1: the second variant of a run)
npm run lab -- fires-hq-full --record --show range,cover
```

| Flag | Meaning |
|---|---|
| `--show a,b` | tables to print (default `casualty,class`); `curves`: all time tables, `sides`: the curves by side, `all` |
| `--side n` | one side only: `casualty` is then what it killed, `losses` and `taken` what it suffered |
| `--bin S` | seconds per time bin (default 10 up to 120 s planned, 30 up to 300 s, else 60; quickwar only) |
| `--out DIR` | where the files go (default `.probe/6.0/war/<preset or scenario>-<UTC stamp>/`) |
| `--norecord` | quickwar without the recorder |

Files: `report.html` (one file, Chinese, light and dark; choose variant and side at the top; it opens with a list of what stands out:
classes far from the median, guns that do not fire with an enemy in range, late first kills, sides that stand still;
limits in `scripts/lab/record/findings.ts`), `records.json` (raw records,
what `compare` reads), `csv/` (one file a table; `csv/side0/` ...; shares as 0..1), and with `--ab` `compare-*/`
(`compare.html`, CSV with mean, standard deviation, difference, noise). Several seeds: all numbers are means per war.

| Table | Content |
|---|---|
| `casualty`, `damage` | killer (down) x victim. Rows `other` (mine, collapse), `friendly` (own fire), `surrendered`, `evacuated`; `works`: crews of fixed works, kept apart from the class. `% of fire` leaves out the last three rows' losses |
| `class` | start, came (after the start: produced, appointed, crews of new works), lost, alive, avg n, kills, K/L, damage done to enemies / taken (own fire too), rounds, hit % (rounds that struck an enemy, bounces included; a shell: hurt at least one), dmg/round, overkill % (of damage dealt + wasted beyond the victim's last hit points), cost lost / killed, dmg/cost (of all fielded), life s of the lost, mean ammo % |
| `dps` | **alive**: damage / unit-seconds on the field. **firing**: damage / unit-seconds in state firing. **nominal**: damage x tempo / interval of both weapons in weapons.csv, every round a hit, open target, no upgrades. `effect %`: damage (with overkill) / what the rounds that hit carry: under 100 plate, cover, blast falloff, weakened shooters; over 100 small arms on troops in the open. A shell can hurt several units |
| `time` | % of unit-seconds, one state at a time: firing (between rounds too), moving, setting up, target but not firing, no target (enemy near), no ammo, suppressed (pinned or routing), reserve (no enemy within 1.5 ranges, at least 300 m); beside them: enemy in range %, and how much of that time it fires |
| `chance` | the same states counted only while an enemy the weapon can hurt is in range |
| `weapon`, `range`, `plate` | per weapon; per distance band when fired; hits, bounces and damage per plate |
| `victim`, `cover` | per class, shelter and motion (broken and fleeing, going back, other movement, standing, gone to ground): share of its time, of its damage taken, damage per 100 unit-seconds there; what each shelter leaves of each weapon |
| `removal`, `first` | losses not by fire (surrender, evacuation, collapse, mine); first seen / fired / killed |
| `tSize tKills tShare tLost tDamage tDps tFire tFiring tAmmo tBuilt` | the same per time bin and class |
| `sSize sPlaces sKills sLost sDamage sIncome` | per time bin and side |

Comparison marks: `*` (★ in the HTML) beyond noise: 95 % t interval over the seeds, a count's spread being at least its
square root. With one seed a side only counts can be judged; `?`: cannot be told. One cell in twenty is marked by chance.

For guns: `--show range,cover,chance,dps`; `--fires` (core/fires.ts) adds why a gun without a target has none
(empty, blocked, refused). Both can run together.

### Result: do the plan's groups ride? (`liftRide.GROUP_LIFT_AB`, 6.0 battle groups)

Six generated maps (seeds 3, 5, 7, 11, 13, 17), 600 s, 4 sides, new command structure on. Places held by all sides, summed over the seeds:

| | 100 s | 200 s | 300 s | 400 s | 600 s | changes of hands |
|---|---|---|---|---|---|---|
| on | 377 | 611 | 710 | 756 | 801 | 94 |
| off | 381 | 617 | 709 | 752 | 801 | 82 |

Equal, so the default is **off**. A slower opening, seen with two seeds, does not hold over six. Two sides, same seeds: 394 on, 373 off at
200 s; 359 on, 337 off at 600 s. What rides either way: fresh units from the capital, a group on the player's order.

### Result: where the losses of the new structure are missing (6.0 battle groups)

4 sides, 600 s, seeds 3, 7, 11, 13, one frozen tree, sums over the seeds. Old structure / new structure.

| window (s) | 0-100 | 100-200 | 200-300 | 300-400 | 400-500 | 500-600 |
|---|---|---|---|---|---|---|
| units lost | 0 / 0 | 6 / 27 | 44 / 42 | 118 / 59 | 193 / 84 | 230 / 125 |
| walking, over 450 m from the ordered place (% of unit-time) | 53 / 73 | 43 / 62 | 34 / 55 | 30 / 49 | 28 / 45 | 27 / 42 |
| an enemy within own weapon range (%) | 0 / 0.4 | 2.0 / 5.1 | 7.2 / 6.4 | 13.8 / 9.0 | 17.1 / 9.9 | 16.4 / 10.7 |

Kills by class, 300-600 s: howitzer 138 / 14, mortar 51 / 10, infantry 124 / 49, light tank 106 / 80, MG 44 / 16, medium tank 29 / 31,
AT gun 16 / 8. Fights with both sides firing: 68 / 34, lasting 70 / 83 s, 7.1 / 7.7 shooters at the most. Damage per second of firing is
equal class by class. So: fewer contacts, not shorter ones and not weaker fire; and a third of the howitzer time (54k / 16k unit-seconds), of
which 78 / 41 % has an enemy in range.

### Result: the go waits for the guns, and howitzers that stay on tow (6.0 battle groups)

2 sides, 900 s, seeds 3, 7, 11, 13, sums. Base = the tree before both. "On tow" = a howitzer on its way to a battery's post keeps its
truck until an enemy is 170 m near (else 450 m).

| | kills | howitzer kills | mortar kills | share of both | gun-seconds firing |
|---|---|---|---|---|---|
| base | 438 | 111 | 2 | 25.8 % | 695 |
| on tow + wait | 372 | 70 | 8 | 21.0 % | 448 |
| on tow, no wait | 432 | 56 | 5 | 14.1 % | 367 |
| neither (kept) | 387 | 112 | 0 | 28.9 % | 665 |

On tow cost howitzer kills in every seed (15 / 37, 9 / 13, 4 / 15, 28 / 47): the guns drive past what they could fire at. Taken out.
The wait was deleted: no preparation opened in any war (no target in sight and in range when the attack stood ready; it forms up 500-1000 m
from its objective, a howitzer reaches 560 m), attacks only went later. It was not measured without "on tow". The totals of one seed
move a lot between forms (seed 7: 96 / 54 kills), so differences in all kills prove nothing here.

### Result: guns that stop where they have work, and posts with a view (6.0 battle groups)

4 sides, 600 s, seeds 3, 7, 11, 13, sums; each pair from one tree. "Firing" = share of unit-time with a shot in the last 12 s, 400-600 s, range over the seeds.

| tree, form | kills | howitzer | mortar | share of both | howitzers firing (%) | mortars firing (%) |
|---|---|---|---|---|---|---|
| A, base | 382 | 33 | 1 | 8.9 % | 4-28 | 0-10 |
| A, mortars and howitzers halt on the road for work | 440 | 25 | 14 | 8.9 % | 3-23 | 5-23 |
| B (new production), base | 523 | 44 | 13 | 10.9 % | 13-29 | 0-8 |
| B, mortars halt; post kept, heights, idle battery moves (kept) | 505 | 37 | 17 | 10.7 % | 14-32 | 6-22 |
| C (one gun per 6 tanks), kept form | 485 | 45 | 28 | 15.1 % | 15-28 | 14-19 |
| C, kept form, 2 sides, seeds 3 and 7 | 76 | 7 | 2 | 12 % | 9-18 | 7-14 |

All on map "generated". On four_cities the shares are higher (one seed of tree B: 45 %): name the map with every share. C has no base of its own.

Artillery share by map, kept for the balance round (tree of 25 December after 8c2118e, 600 s, spectate, "medium"; share in minutes 5-10):
- 1v1 greystone_pinecreek, seeds 3, 7, 11, 13: 45 of 175, 22 of 105, 57 of 141, 32 of 91 kills = 30 %; minutes 5-10: 26, 21, 44, 48 %.
- 4 sides four_cities, seeds 3, 7: 68 of 253, 65 of 243 = 27 %; minutes 5-10: 34, 31 %. 4 sides generated (a later tree, seeds 3, 7, 11, 13): 56 of 613 = 9 %.
- The number of howitzers is much the same (1.4-1.9 a side on greystone, 2.5-2.7 a side on generated). On greystone a howitzer fires 4.6 shells a minute at 459 damage each, on generated 0.55 at 228 (seeds 11, 13).
- On greystone the front stands (nearest enemy of a fighter: 32 % at 300-500 m, 8 % beyond) and men stand in crowds (44 % with three or more beside them); on generated 64 % are on the move in the open, 48 % alone.

Batteries for held lines (`gunsDeal.ts`), one pair on one tree: generated, 4 sides, seed 11, 600 s, without / with the rule. One seed: it shows how the rule behaves, not how much it is worth.
- Held group in contact with 4 or more enemies near: a howitzer fires at them in 4.8 / 7.7 % of the samples (one in range 53 / 49 %). Attack gone in and in contact: 14.1 / 15.8 %.
- Time of the batteries with the rule: 84 % for attacks, 16 % for lines; 12 changes of place among all batteries in the war. Guns lost 2 / 0 of 16; time with an enemy within 200 m 5.2 / 0.9 %.
- Operations begun 10 / 11, gone in 9 / 11, ended `reached` 5 / 5; places lost 19 / 18.
- A first version put threatened lines before the attack: in two wars (seeds 3, 7) the attack then had no gun at all, since some stretch is threatened nearly always and a side has mostly one battery.
Seen targets deeper behind the front are not hidden by near ones: every enemy seen in range is weighed by itself. When a howitzer had a target, one 100 m deeper and worth over 1.2 x more was there in 7 % (greystone_pinecreek, 4 wars) and 16 % (four_cities, 2 wars) of the samples.

Why howitzers were on the road (`groupFires.ts`, `tow.ts`; journal of each gun, every second; before / after, one tree, 1v1, HQ on both sides):
| | greystone_pinecreek seed 3, 600 s | seed 11, first 500 s after, 600 s before | generated seed 11, 500 s |
|---|---|---|---|
| set and firing | 38 / 87 % | 72 / 90 % | 15 / 12 % |
| walking by hand | 52 / 1 % | 18 / 2 % | 9 / 9 % |
| guns that arrived at a post, of marches begun | 2 of 28 / 2 of 16 | 2 / 1 | 0 of 21 / 3 of 18 |
| not at its post, but the supported ground and work in reach | 100 / 91 % | 63 / 72 % | 1 / 8 % |
Causes: (1) a post laid forward for an enemy battery out of range made all guns leave as if in danger: they passed targets on foot for a minute and were called back (19 times in the three wars, never there). (2) The rule that a battery's guns stay on the truck until an enemy is within 170 m had gone with the old command structure (450 m since). (3) A gun with work and its task's ground in reach still counted as away.
On generated the marches are long (1000 m, 85 s on the truck). Before, the guns stopped 250 m short, out of reach of the attack; after, they are in reach of it. With 4 sides and 300 s (four_cities, seed 3) both runs are the same: the first howitzer comes at 270 s.

Also tried on B, seeds 3 and 7: howitzers go to their post first, past targets. Howitzer kills 27 / 7. Near the front the truck is
refused, so the gun is pushed by hand for minutes with the enemy in range. Taken out.
What the kept form does: guns and mortars fire more of their time. It does not make more kills; differences of this size lie within the
scatter between seeds. Where the rest is (tree A, all units seen in range of a howitzer that does not fire): own troops too near 59-63 %,
a single unit on the move 16-17 %, a single vehicle 11 %. So a better post cannot give much more: the enemy in sight is mostly the one our
own men are fighting.

### Result: a lone tank in a defended capital (6.0)

Case: the owner's war (four sides, fog, seed 11), t 1370-1566: tanks without foot in side 1's capital, the last one alone and never hit. With a tank
in range the anti-tank guns there had 845 gun-seconds: about 300 pushed past it by hand, 200 set up without a line of sight, 80 on the way to a post, 50
able to fire. On average 6.7 squads with a loaded launcher stood within 300 m of a tank, 0.16 within the launcher's reach.

Scene: the same capital, the recorded defenders within 230 m, the tank told to stay where it stood at t 1490, 1510 and 1535 until 30 % of its
strength is left (where a tank turns back by itself); 150 s.

| | runs | down to 30 % within 60 s | within 150 s |
|---|---|---|---|
| before | 9 | 0 | 0 |
| only: who is in contact (`contactDistance`) | 6 | 0 | 0 |
| all but the hunt (`HUNT_AB.on` off) | 9 | 0 | 3 |
| all | 12 | 7 (median 58 s) | 12 (slowest 146 s) |

Not measured: a tank that drives on, one with foot beside it (left to the guns), a whole siege.
The rules are in ARCHITECTURE_6 (突进来的单辆坦克); the test is `tests/loneTank60.test.ts`.

### Result: a known tank is the group's business (6.0)

Case: 7-11 % of the foot of a superior side stood before a known tank, each squad by itself. Whole wars of 1800 s, one each, before -> after:

| | two sides, seed 3 | four sides, seed 7 | four sides, seed 11 |
|---|---|---|---|
| share of foot in tankAlert, mean of the sides | 10 -> 5 % | 8.5 -> 8 % | 6 -> 4 % |
| worth lost: foot | 35.4k -> 36.9k | 58.6k -> 65.6k | 78.7k -> 83.7k |
| crew weapons | 30.9k -> 28.5k | 48.5k -> 60.7k | 53.1k -> 64.5k |
| vehicles | 49.0k -> 50.4k | 66.5k -> 49.4k | 64.2k -> 51.8k |
| nobody can deal with it, the odds ours (of the group-tank-seconds) | 6 % | 29 % | 9 % |

All of them together lose about as much as before (+0 to +2 %); more of it is foot, in the wars of four sides also crews, less vehicles. One war
each: the wars part ways early, so no single row is proof. In seed 7 one losing side stood with 37-39 % of its foot from t 600 to 1200.
Before the named gun rode until an enemy can fire at it, 85-90 % of the squads that stood waited for a gun that came by hand.

Drill, 12 seeds, paired: `bt-e4` (1:1) ground held +159 m (+-36), attacker's losses -1.6 (+-1.0). `bt-e4-2to1`: +163 m (+-65), attacker's losses
+1.5 (+-1.2), defender's +2.8 (+-1.2). `bt-e3`, `bt-e3-2to1` (6 seeds): identical. Switch: `DEAL_AB.on`; test `tests/tankDeal60.test.ts`.

### Result: guns that were named for a tank and did not fire (6.0)

Four sides, fog, to t 900, one war each, before -> after. Group-tank-seconds with the odds ours:

| | seed 7 | seed 11 |
|---|---|---|
| under fire | 4355 -> 15655 | 2483 -> 10466 |
| a gun named only | 31527 -> 14676 | 34277 -> 19556 |
| nobody | 5598 -> 3244 | 5902 -> 6296 |
| longest a gun was named without fire | 162 -> 79 s | 245 -> 126 s |
| foot standing before a tank | 3.2 -> 1.5 % | 2.0 -> 1.7 % |
| anti-tank guns lost | 69 -> 59 | 68 -> 53 |

Causes: our tanks were never counted as firing (they keep `setup` "packed"); 65-73 % of the gun-seconds went to a tank while the gun was on
its way to another; a gun ran after a moving tank; a gun was named with no place to fire from, or stood before a plate it cannot pierce.
"Nobody" that is left: mostly guns of neighbours on the march, which are not taken.

### Result: batteries sent onto the enemy's ground (6.0)

Case: seed 11, four sides, fog, to t 450. Counted once a second for the guns of the battery groups.

| | before | after |
|---|---|---|
| gun-seconds counted | 679 | 706 |
| on enemy ground | 159 | 0 |
| within 150 m of it | 244 | 9 |
| areas given within 150 m of it | 198 of 339 | 0 of 339 |
| guns lost | 2 | 0 |
| rounds fired | 0 | 2 |

On a later base, to t 900, before -> after:

| | seed 11 | seed 3 |
|---|---|---|
| gun-seconds within 150 m of enemy ground | 300 of 5222 -> 215 of 5276 | 1378 of 5008 -> 169 of 5346 |
| areas given within 150 m of it | 999 of 2198 -> 79 of 2198 | 1210 of 2098 -> 42 of 2100 |
| guns lost | 3 -> 1 | 3 -> 2 |
| rounds fired | 98 -> 83 | 129 -> 119 |

What is left: ground that changes hands under a battery that is there already. Tests: `tests/groupFires60.test.ts` (on ground of ours),
`tests/gunsDeal60.test.ts`, `tests/forcePlan60.test.ts` (it stays under one task).

## The one long run

`npm run release:check` is the only long run and is for the last check before a release. No lab
command starts it. Today it is the whole-war gate: quickwar preset `full`, five games as shipped,
each to 3000 s (`scripts/lab/start.mjs`, `scripts/quickwar/presets.ts`).

These older long-running scripts still exist as separate programs and are to be merged into
`release:check`: `scripts/soak.ts`, `scripts/lab30/anomaly.ts`, `scripts/challenge.ts`,
`scripts/perf.ts`. Do not use them as a working loop.

## Older lab documents

These record results of earlier rounds. The long runs they describe are pre-release only:

- [BALANCE_LAB.md](./archive/BALANCE_LAB.md) (Chinese): balance rounds 1.0 to 2.2.
- [STRATEGY_LAB.md](./archive/STRATEGY_LAB.md): operation statistics and AI rounds to 3.0.
- [CHALLENGE_LAB.md](./archive/CHALLENGE_LAB.md): scripted strategies against the AI.
- [DEBUG_LAB.md](./DEBUG_LAB.md): anomaly detection in whole wars.
- [COMMAND_V2.md](./archive/COMMAND_V2.md) section 6: verification by soak and strategy runs.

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

## Battle pack: whole wars on another computer

`npm run battlepack -- [OUT.mjs]` (`scripts/battlepack/`) bundles the sim, its data tables and a runner into ONE file of about 1.2 MB that needs
only Node.js 20 or newer; with `--zip` it makes the folder and the zip for the owner's computer, with a `run.bat` to double-click. Options of the
runner: `--pack long` (13 wars of 10 to 60 minutes, the default) or `short`, `--jobs N`, `--scale 0.1` (a tenth of the length, to try the pack out). It
writes one file, `littlewar-result-<build>.json.gz`, anew after every war; started again it goes on with the wars that are missing. The
first war of the long pack runs alone: its tick times measure that computer. `node scripts/battlepack/check.mjs FILE` says what to look at first and fails on
faults; `read.mjs FILE OUTDIR` writes each war out in full.

BEFORE A COMMIT THAT TOUCHES THE COMMAND: `npm run battlepack -- /tmp/b.mjs && node /tmp/b.mjs --pack short`, then `check.mjs` on the file. It fails when a
side begins more than 5 attacks within 60 s, or the same one more than 3 times, or the same one again at once when it has ended.

Kept per war (`war.ts`): a row a side every 15 s (population, money, army against plan, reasons of the production, tasks and states of the battle
groups, units stuck on the way, near the capital, finished units not yet out), events (places, attacks begun and ended with the reason, pacts,
sides out), every attack with both sides' worth and its end, raids, named anti-tank guns, groups that stand still on an errand (`watch.ts`), tick times per minute, the war record (who killed whom), the end state's hash. Processor name, cores and memory are kept too; no names and no paths.
