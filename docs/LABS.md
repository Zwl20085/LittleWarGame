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
| command | two preset armies under the sim's own HQ and front planners (`sim.step`) | `scripts/lab/command/` | `scripts/lab/scenarios/command/` | 2 runs, 15 s |
| supply | fronts short of ammunition, one stock, a truck fleet, the sim's convoy logic | `scripts/lab/supply/` | `scripts/lab/scenarios/supply/` | 2 runs, 15 s |

**The new command structure.** `COMMAND6_AB` (`src/sim/groups/contracts.ts`, `{ on }`, ships off) is the one switch of the 6.0
command structure (ARCHITECTURE_6.md): `--ab COMMAND6_AB=on` runs the same seeds under it in the command, breakthrough and
supply families; the war trace takes `--command6`. With it on, the switches of the old planners (`SECTOR_AB.*` operations,
`DEFENCE_AB`, `BLOCK_AB`, ...) act on code that no longer runs.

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
(`src/sim/crossingArbiter.ts`): `party` (a mission number: the units carry an axis intent), `player` (under a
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
opened no operation at all: `axisIdle:directive:contract` was 45 of 104 HQ looks on `line-equal-lines`; with
`HQ_OPS.contractCounter=true` a trailer that is not clearly the weaker keeps one local counter-attack; it is OFF by
default since the pace round: on `line-equal-lines`, 6 seeds, places taken 0.00 / 0.00 with it against 0.83 / 0.83
without, at the same losses). That, and
not a want of superiority, was most of the "15 % attacking" of that scenario; `line-equal-war` is the same armies
with `midWar`. The capitals stand 1,050 m behind the lines: the home guard held 12 - 19 of 80 units (every MG)
until 6.0's rule (an enemy our manned line stands in front of is not the capital's threat; mission units only on
the alert; a third of the crew weapons at most): now 4 - 9 % of unit-time, the standing garrison and the diggers.
`pincer-pocket` and `pocket-held` are the scenarios with a real pocket. `pocket-held` (East's main line now starts
at x 850, 400 m further back, so that it does not walk up to the detachment before the arms have formed) still
gives no large pocket: East's largest sealed pocket was 2 - 3 squads on average over 4 - 6 seeds, with the bypass
on or off. What changed: the arms no longer stand in front of the body (a party fights the contact on its way
only; one debug seed: the southern arm went round by its waypoint and stood 150 m from the junction with 10 of 19
squads). What still stops the pocket: each arm is 19 squads and leaves 5 as a screen, the shoulders are refused
for want of force, East's HQ strikes at the necks, and the northern arm stalled at its tail under that attack.
The scenario needs an attacker with force for two arms, two screens and four shoulders, or a smaller body.

Switches of the ground-taking round, all single numbers for `--set`: `BYPASS.on=false` (the party fights the
contact nearest its objective, as before), `HQ_OPS.carryOn`, `HQ_OPS.headOn`, `HQ_OPS.redirect`,
`HQ_OPS.contractCounter`, `HQ_OPS.keepFacing`, `HQ_OPS.reopen` (each `=false`), `HQ_OPS.formTopUpS=9999` (a forming
main effort is made up for ever, as before). Several at once: `--set "A.x=1;B.y=false"`. `counts:` of
`LAB_CMD_DEBUG=1` shows `bypassOpened / bypassRefused:*`, `mainCarriedOn`, `mainRedirected[:headOn]`,
`mainRecalled:massed`, `axisIdle:massed`, `localCounterOpened`, `reopenOpened / reopenRefused:*`.
**The arm trace.** `LAB_ARM_TRACE=1 npm run lab -- <scenario> --n 1 --nocheck` follows the main effort of West (its
largest live axis that is no shoulder, holding attack or pocket task) squad by squad, once a second. Every 20 s: task
state / party mode, squads, distance of the body and of the party's line to the objective, how many squads fired in
those 20 s, the body's extent along and across its way. At the end, per phase (forming, active/push, active/hold):
the share of squad-seconds by status, combat state, moving / still and firing / still on the slot / still off it,
distance to the slot, with a target or not. Then all infantry of West by owner of its intent (sector, reserve, axis,
front, routing): share of squad-time, % moving, % of the moving with no enemy within 400 m (marching, not fighting),
% firing. `LAB_ARM_SQUADS=1` adds every 5 s one line with five of the arm's squads (place along the axis, slot,
status, hp, morale). One seed only (the trace is a global of the run).
`at-placement` (file `support.json`): West holds a line with 6 AT guns and 6 MGs in the village map, East attacks with
12 medium tanks. Read with `--record --show casualty,time,chance` and `LAB_CMD_DEBUG=1` (`supportJoined`,
`supportShifted`, `supportLeft:frontPushes|unfit|taken|sectorGone`, `axisGunJoined / Follows / Set`);
`--set SUPPORT.on=false` is the placement before stage E 4.3. Other switches of this round: `PARTY_FORM.block`,
`PARTY_FORM.pushRule`, `HQ_OPS.neckToBody`, `AXIS.formBodyShare=0`, `HQ_OPS.reserveKeepsPosts`.
**Every switch of the operations layer** (old command structure only: with `COMMAND6_AB` on they do nothing, and they go at the
cut-over; all `--set X=false` unless a value is shown; several: `--set "A.x=1;B.y=false"`):

| Table | Switches |
|---|---|
| `SECTOR_AB` (`sectorTable.ts`) | `on`, `axes`, `ops` (the operations budget), `pincer`, `shoulders`, `exploit`, `oneChooser` |
| `HQ_OPS` (`hqOps.ts`) | `restToReserve`, `carryOn`, `redirect`, `headOn`, `keepFacing`, `contractCounter`, `reopen`, `neckToBody`, `reserveKeepsPosts`, `frontsWaitForMains`; values: `formTopUpS=9999`, `mainMaxUnits`, `massRatio`, `reserveMax` |
| `BOLD` (`hqOps.ts`) | `on` (boldness by superiority); values: `parity`, `full`, `flankRatio=1e9` (no decided flank) |
| `BYPASS` (`bypassTable.ts`) | `on`; `max=0` (the party keeps its contact line on its way but never goes round); `maxDetour=99` (any waypoint, as before the pace round) |
| `PARTY_FORM` (`frontslots.ts`) | `block` (the party as one block on its line of attack), `pushRule` (go in at superiority or with fire superiority) |
| `AXIS` (`drawnAxis.ts`) | `formBodyShare=0` (an arm of the HQ forms up on its exact slots, as the player's arrow does) |
| `SUPPORT` (`supportPosts.ts`) | `on` (quotas, AT places, tenure, the AT reserve); `axisGuns=0`, `atReserve`, `tenureS=0` |
| `DEFENCE_AB`, `NECK`, `PINCER`, `AXES` | as before (see above) |

`line-equal-long` (group `long`, its own file) is `line-equal-war` for 480 s (the schema allows 480 s now): run it
one seed a command (`--n 1 --seed0 K`), 50 - 110 s each on a loaded machine.

The other engineers' sources change under a running lab (it builds from `src` at every command), so a set of
commands compared with each other must run from ONE frozen copy of `src`, `scripts`, `docs/data` and
`tests/fixtures` (node_modules linked), not from the working tree.

The machine: wall times and budgets were measured at a load average of 2 - 3; with other labs running beside it
(load 12 - 14) the same scenario takes 2 - 3 x as long and reports OVER BUDGET. Compare a switch on / off in two
runs one after the other, not against the budget.

An ordered axis or pincer of a scenario goes in as an assault (`press`). `LAB_CMD_DEBUG=1 npm run lab -- <scenario> --n 1`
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

### Fires: what the artillery does (group `fires`, families combat and command)

`"fires": true` in a scenario adds two tables (`scripts/lab/core/fires.ts`, read only): kills by arm (`artyKills` and
its error `artyKillsSe`, `kill_mortar`, `kill_howitzer`, `artyDamage`, `gunShare`, `killsPerMin`) and the time
budget of the mortars and howitzers (`mortar_moving`, `_dry`, `_setup`, `_empty` = no target in range, `_blocked`,
`_refused` = target too near friends or not worth a shell, `_waiting`, `_reloading`; the same for `howitzer_`), with
shells, hits, damage and kills a shell, and SP a gun a minute. Other keys: `spacingM` on a combat side (interval of
the squads on its line), `startS` in a command scenario (match time at the start, default 300: unlock times count).
`npm run lab -- <scenario> --seed0 4 --n 4` runs seeds 4 - 7: cut a long seed set into pieces under 120 s.

| Scenario | What it is |
|---|---|
| `fires-assault-both`, `-attacker`, `-defender`, `-none` | 29 units assault a trench line; guns on both sides, one, neither |
| `fires-v-massed`, `-spread`, `-trench`, `-moving` | 4 mortars and 2 howitzers against 12 squads 12 m apart / 40 m apart / dug in / walking |
| `fires-hq-full` | 58 units a side under their HQs, combined arms, ammunition full |
| `fires-hq-supply` | the same with trucks, real ammunition and production |
| `fires-hq-late` | the mix that stood on the map at 20 minutes of a 30-minute war (4 howitzers, 13 tanks a side): the mid-war share |
| `fires-hq-opening` | the first 5 minutes at half scale: rifles only, production, unlock times |
| `fires-hq-hills` | minute 2:30 to 5 with the forces of a war then, on map `hills` (relief of a war map): do mortar crews fire or walk to a height? |
| `fires-hq-mid` | what stood on an eighth of the map at 10 minutes (4 howitzers a side), on `hills`: minutes 5 to 15 |
| `fires-hq-opening-guns` | the same with the guns of `OPENING_GUNS_AB` (off in the game) |

A lab's artillery share is not a match's: the armies start near contact, and every map but `hills` is level, which hid that mortars walked to heights. Use the group for on / off comparisons.
How near they come (2026-12-24): `fires-hq-late` gave 50 - 55 % where the 30-minute war had 47 %; `fires-hq-opening` 38 - 43 %
where the smoke had 38 - 49 %, and 11 - 18 % where it had 15 %. `fires-hq-supply` reads high: its two sides hardly close.
A smoke has 20 - 50 kills: its share is good to +-6 to 11 points. `npm run quickwar -- smoke --fires` prints the same tables for a war.
The command scenarios take 9 - 25 s of wall time a run, so run one a command with `--n 2` to `4`.

### Fire missions (family "command", 6.0 stage E)

`axis-prepared` (6 howitzers a side, so each HQ has an artillery group) and `defensive-fire` (only the weaker East has guns). The table's
column "fire missions (rounds)" gives missions opened and rounds fired by kind, both sides together, and how long a ready main effort
waited for its preparation. The HQ's own missions ship off: `--ab FIRE_AB.hq=on` turns
them on (then `FIRE_AB.preparation=off` and so on); `OBSERVE_AB.guns=off` lets guns
fire at everything (as shipped: only at what their side sees). They take 25 s and more a run: start with `--n 4`.
`FIRE_LAB.sides=1` gives only the west an HQ artillery group (2: the east), `FIRE_LAB.eyes=on` a perfect observer; the table
"west / east per run" compares the sides. `guns-wide` (group `gunwar`, about a minute a run) has 16 howitzers a side.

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

**Added in the whole-war round.** Switches: `BOLD.cols`, `BOLD.formShare`, `BOLD.frontsGoAt=9` (the fronts never
go beside the operations), `SUPPORT.atPlace`, `SUPPORT.oneHolder`, `BYPASS.marchThrough` (off: measured worse),
`ENVELOP.on`, `ENVELOP.atTotal`, `DEFENCE.pressPocketMaxShare=0`, `DEFENCE.pressInShare=0`, `DEFENCE.pressArmyShare=0`,
`DEFENCE.frontsHoldByPress`, `HQ_OPS.homeAlarmShare=0` (each of the last five: as before the round). Round 2:
`HQ_OPS.concentrate` (values `concRatio`, `concMinRatio`, `concRadiusM`, `concShare`, `concMaxUnits`),
`HQ_OPS.massMaxLineShare=0`, `HQ_OPS.restHoldS` (ships 0 = off); counters `concentrated:<ratio>`, `concRefused:noPick|noForce|ratio<x>`. Scenarios:
`line-3to1-depth` (file `long.json`: 120 against 30 forward and 10 in a second position), group `envelop`
(`envelop.json`: `envelop-3to1`, `envelop-wide-25` on the map `wide` 4,400 x 3,200 m with 11 villages a side,
`envelop-wide-parity`, which must show `envOpened 0`). Result fields: `pen120`, `pen180`, `takenS`, `taken180`,
`envOpened`, `envSealedS`, `envTrapped`, `envLeft`, `envPhase`, `envPlanMs`.

**The HQ trace of a whole war** (`scripts/lab/trace/`, not a lab scenario: it plays the comparison war itself, about
one wall second per game second on a busy machine, so use it for a question only a whole side can answer):
`node scripts/lab/trace/run.mjs [--seed 7] [--from 200] [--until 640] [--every 40] [--side N] [--set "DEFENCE.x=0;HQ_OPS.y=false"]`
(`--set`: tables `DEFENCE`, `HQ_OPS`, `BOLD`, `ENVELOP`, `AXES`, `SECTORS`, `SUPPORT`). Every sample: places per side
and how many changed hands; the HQ's counters since the last sample (all sides); per side the directive, boldness,
`pressLevel` and every threat record (level, units, strength / own, pocket sectors / depth / value inside), home
alarm, free force; infantry, MGs and AT guns by the owner of their intent (number, % that moved, % with an enemy
near, metres moved, % whose goal jumped over 80 m, % on a rail trip, metres to the goal); the operations and every
axis task (kind, state, units of need, age, party mode and reason, holds); the fronts and whether each may attack;
the reserves.

**The prepared front on Two Wings Plain** (`scripts/lab/trace/wings.ts`, not a lab scenario: 80 to 140 s of CPU for
420 to 600 s of game): two armies along the formed line of the map `two_wings`, one side `--ratio` times the other,
both in battle groups under their own HQ (`COMMAND6_AB.on`), nothing ordered, nothing produced. It answers whether the
force plan OFFERS an envelopment on ground made for one, chooses it, and what becomes of the arms and of the defender:
`node scripts/lab/trace/wings.mjs [--ratio 2] [--until 600] [--every 20] [--seed 0] [--strong 0] [--settle 60] [--probe]`
`[--noguns] [--march S] [--bold X] [--only]`. `--settle S`: both sides under `defend` first, so that the first operation
is chosen on a formed line. `--probe`: ask the envelopment's planner at every sample, also while an operation is under
way (the force plan does not). The last lines give the operations begun, how often the planner was asked, the first
time of each step (arm goes, past its break-in, at the junction, sealed) and how each operation ended.
`BODY`: every fighting unit that was ever inside the ring, by its true place: lost inside, got out alive (each before and
after the seal), still inside, ever cut off. Whether a ring is closed is asked by `src/sim/groups/pocketClosed.ts`.

### Family "breakthrough": the local breakthrough drill

`scripts/lab/breakthrough/` (scenario.ts, run.ts, report.ts), scenarios `scripts/lab/scenarios/breakthrough/ladder.json`.
ONE local attack on 1,200 m of front, forces in the class mix of a war at minutes 6 to 10 (30 defending units; 30, 60
or 90 attacking ones), 300 s, 4 seeds by default. West attacks east. Ground: level, 2800 x 1600 m; each side a column
of three villages 300 m from the middle, one place 650 m deep, the capital at 1,250 m. The defender's line stands at
x +100, the attacker's start line at x -200. The run is `sim.step` frozen as the command lab is (nothing produced,
treasuries and ammunition put back every second; `"realSupply": true` leaves the ammunition alone).

**Cells of the 6.0 structure** (`attacker: "groups"`): `bt-g3`, `bt-g4` and their `-2to1` (forces as the ladder), and the
establishment cells `bt-e3`, `bt-e4` and `-2to1`, with `-old` for the old structure (`establishment: true`: crew weapons per
battle group's establishment on both sides, `FORCE_EST`; not comparable with the bt-g / bt-r figures). The drill hands the
groups their tasks as the plan would and gives them as the player's (`byPlayer`) only so that the force plan leaves them
alone; because a player's own task is never `outmatched`, the drill sets `EXEC_RULES.playerPresses = false` (groupExec.ts)
at its start, so the rule is measured. Figures per sample and at the end: `infMedian`, `held` (the third foremost infantry
squad: the ground held; "broke through" = 650 m past the line) and `tankLead`. Seeds in pieces: `--seed0 K` (0 allowed); a
run that wrote no results for a scenario ends with exit code 2. `LAB_BT_TRACK=1` adds `track` to each
result: every second, every living unit of both sides (id, class, owner, x past the line, z, hp %, state, fired, target's x,
6.0 phase / role / act as an index into `trackKeys`); about 2 MB a seed, for the split of an attack by step.

HOW A CHANGE IS JUDGED in the drill: on the four establishment cells (bt-e3, bt-e4 and both at 2:1), 12 seeds each, paired by
seed against the base state: the mean difference with its standard error for ground held, attackers lost and defenders
lost, plus break-throughs. Clear = more than two errors better in one of them and none clearly worse; a mean of 12 seeds
on one cell moves by some 30 m by chance and decides nothing. `scripts/lab/breakthrough/judge.py BASE STATE...` prints it
from the results files (`LAB_JUDGE_ROOT/<STATE>-s<K>/<cell>/r/results.json`, the old structure under `j-old`).

**The ladder** separates the fight from command. Each rung adds one layer; the rung at which the breakthrough dies
names the layer at fault:

| Rung | Scenario | Adds |
|---|---|---|
| 1 | `bt-r1` | the fight alone: the attacker formed in a block 300 m off, one drawn arrow naming every attacking unit (`openAxisTask`, `manual`); the defender a standing line (hold-here orders), no trenches, guns or reserve |
| 2 | `bt-r2` | finished trench bays under the defender's line (the sites `layoutDefenceLine` gives a `trench1` line) |
| 3 | `bt-r3` | the defender's mortar and two howitzers |
| 4 | `bt-r4` | the defender's HQ commands its line (no hold orders), with a local reserve (4 squads, 2 tanks) and its ladder |
| 5 | `bt-r5` | the attacker's HQ commands instead of the arrow (same block); `bt-r5o`: the HQ's own call ordered at 5 s (`sectorAxis.openSingle`): it executes, it does not choose |
| 6 | `bt-r6` | the attacker starts where a war has it: 55 % along the line, the rest at its places |
| 7 | `bt-r7` | the wide ground (3,000 m of line) with both sides' neighbours on both flanks |

Groups: `breakthrough` (1:1), `bt2` (`bt-r1-2to1` ...), `bt3` (3:1), `btx` (single layers taken out of rung 4:
`bt-r4-noarty`, `bt-r4-nores`, `bt-r4-noguns`). Every layer is also a scenario key (`trenches`,
`defArty`, `defLive`, `defReserve`, `attacker`: arrow / single / hq, `gather`, `neighbours`, `atkArty`), so one layer can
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
200 s; 359 on, 337 off at 600 s. What rides either way: fresh units from the capital, a group on the player's order, the closing arm of an envelopment (`PlanMemory.riders`).

### Result: rifles before MGs in production? (`groupProduction.ts`, 6.0 battle groups)

A side starts with 144 rifle squads in 16 full groups and 1 MG; at 200 s it stands near its establishment (179 rifles, 37 MGs a side, seed 3). So
MGs are a large part of what is *built* early. Two other rules, 4 sides, 600 s, seeds 3, 5, 7, 11, 13, 17, sums over the seeds:

| | changes of hands 300-600 s | places at 600 s | units lost 300-600 s | built rifles / MGs |
|---|---|---|---|---|
| now: fill the missing seats | 70 | 837 | 463 | 1076 / 916 |
| (a) weapons in proportion to the rifles while the plan wants more groups | 56 | 815 | 546 | 1244 / 817 |
| (b) always built in the establishment's proportion | 72 | 849 | 485 | 2296 / 416 |

Paired by seed, (a) holds 3.7 places fewer (t = -2.7; fewer in 5 of 6 seeds), (b) 2 more (within noise). Losses differ within noise. The rule stays as it was.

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
| on tow + wait (`FIRE_AB.awaitGuns`) | 372 | 70 | 8 | 21.0 % | 448 |
| on tow, no wait | 432 | 56 | 5 | 14.1 % | 367 |
| neither (ships) | 387 | 112 | 0 | 28.9 % | 665 |

On tow cost howitzer kills in every seed (15 / 37, 9 / 13, 4 / 15, 28 / 47): the guns drive past what they could fire at. Taken out.
The wait ships off: no preparation opened in any war (no target in sight and in range when the attack stood ready; it forms up 500-1000 m
from its objective, a howitzer reaches 560 m), attacks only went later. It was not measured without "on tow". The totals of one seed
move a lot between forms (seed 7: 96 / 54 kills), so differences in all kills prove nothing here.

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
